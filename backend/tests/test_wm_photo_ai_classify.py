"""AI photo classification and CompanyCam sync against the real photo repository (in-memory SQLite)."""
import asyncio
import io
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from PIL import Image
from sqlalchemy import create_engine, event, text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import settings
from app.domains.water_mitigation import api
from app.domains.water_mitigation import service as service_module
from app.domains.water_mitigation.ai_classification_service import (
    RESULT_VERSION,
    ai_classification_service,
)
from app.domains.water_mitigation.models import (
    PhotoAnalysisCache,
    PhotoCategory,
    WMPhoto,
    WMPhotoCategory,
)
from app.domains.water_mitigation.photo_similarity import compute_visual_signature
from app.domains.water_mitigation.repository import WMPhotoRepository
from app.domains.water_mitigation.service import WaterMitigationService
from app.main import app as _app  # noqa: F401 - registers every model the mappers refer to

AI_RESULT = {"category": "reading-wet", "confidence": 0.9, "version": RESULT_VERSION}


@compiles(JSONB, "sqlite")
def _jsonb_on_sqlite(element, compiler, **kw):
    return "JSON"


@compiles(PG_UUID, "sqlite")
def _uuid_on_sqlite(element, compiler, **kw):
    return "VARCHAR(36)"


class SQLitePhotoRepository(WMPhotoRepository):
    """The base repository passes dates as ISO strings, which SQLite's DateTime refuses."""

    def _prepare_sqlalchemy_data(self, data):
        prepared = super()._prepare_sqlalchemy_data(data)
        if isinstance(prepared.get("captured_date"), str):
            prepared["captured_date"] = datetime.fromisoformat(prepared["captured_date"])
        return prepared


def image_bytes(color=(120, 40, 200)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, format="JPEG")
    return buf.getvalue()


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    event.listen(
        engine, "connect",
        lambda conn, _: conn.create_function("gen_random_uuid", 0, lambda: str(uuid4())),
    )
    for model in (WMPhoto, PhotoCategory, WMPhotoCategory):
        model.__table__.create(engine)
    # Two PhotoAnalysisCache models share this table, so its metadata also carries the
    # pack estimate cache's required columns. Only the ones the WM model writes are made here.
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE photo_analysis_cache (id VARCHAR(36) PRIMARY KEY, photo_id VARCHAR(36), "
            "ai_result JSON, user_corrected BOOLEAN, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, "
            "updated_at DATETIME)"
        ))
    session = sessionmaker(bind=engine)()
    yield session
    session.close()
    engine.dispose()


@pytest.fixture
def classifier(monkeypatch):
    """AI enabled, with the vision call replaced. Returns the calls it received."""
    calls = []

    async def classify(image_data, mime_type):
        calls.append(image_data)
        return dict(AI_RESULT)

    monkeypatch.setattr(settings, "ENABLE_AI_PHOTO_CLASSIFICATION", True)
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(ai_classification_service, "classify_photo_two_phase", classify)
    return calls


def add_photo(db, path, signature=None) -> WMPhoto:
    photo = WMPhoto(
        job_id=uuid4(),
        file_name=path.name,
        file_path=str(path),
        mime_type="image/jpeg",
        source="manual_upload",
        visual_signature=signature,
    )
    db.add(photo)
    db.commit()
    return photo


def classify_photo(db, photo, monkeypatch, force_refresh=False):
    monkeypatch.setattr(api, "require_photos", lambda *args: None)
    return asyncio.run(api.ai_classify_photos(
        request=api.AIClassifyRequest(photo_ids=[str(photo.id)], force_refresh=force_refresh),
        background_tasks=None,
        service=SimpleNamespace(photo_repo=SQLitePhotoRepository(db)),
        db=db,
        current_staff=None,
    ))


def test_ai_classify_fingerprints_and_classifies_an_uncached_photo(db, classifier, monkeypatch, tmp_path):
    data = image_bytes()
    path = tmp_path / "photo.jpg"
    path.write_bytes(data)
    photo = add_photo(db, path)

    response = classify_photo(db, photo, monkeypatch)

    assert response.failed == 0 and response.classified == 1
    assert response.results[0]["category"] == "reading-wet"
    assert classifier == [data]
    # Rolling back shows both writes were committed, not just flushed
    db.rollback()
    assert db.get(WMPhoto, photo.id).visual_signature == compute_visual_signature(data)
    assert db.query(PhotoAnalysisCache).count() == 1


@pytest.mark.parametrize("original, read", [(image_bytes((9, 9, 9)), image_bytes((9, 9, 9))), (None, image_bytes())])
def test_a_companycam_photo_is_read_from_its_original(db, classifier, monkeypatch, tmp_path, original, read):
    # What the sync stores is a 400 px copy: good enough only when CompanyCam can't be reached
    class FakeCompanyCam:
        def __init__(self, api_key):
            pass

        def get_photo_url(self, photo_id):
            return f"https://cc/{photo_id}/original.jpg"

        async def download_photo(self, url):
            if original is None:
                raise OSError("CompanyCam is down")
            assert url == "https://cc/3822/original.jpg"
            return original

    monkeypatch.setattr("app.domains.integrations.companycam.client.CompanyCamClient", FakeCompanyCam)
    monkeypatch.setattr(settings, "ENABLE_INTEGRATIONS", True)
    monkeypatch.setattr(settings, "COMPANYCAM_API_KEY", "test-key")
    path = tmp_path / "copy.jpg"
    path.write_bytes(image_bytes())
    photo = add_photo(db, path)
    photo.source, photo.external_id = "companycam", "3822"
    db.commit()

    assert classify_photo(db, photo, monkeypatch).failed == 0
    assert classifier == [read]


def test_ai_classify_leaves_an_existing_fingerprint_alone(db, classifier, monkeypatch, tmp_path):
    path = tmp_path / "photo.jpg"
    path.write_bytes(image_bytes())
    photo = add_photo(db, path, signature="existing")

    response = classify_photo(db, photo, monkeypatch, force_refresh=True)

    assert response.failed == 0
    db.rollback()
    assert db.get(WMPhoto, photo.id).visual_signature == "existing"


def test_ai_classify_is_not_blocked_by_an_image_it_cannot_fingerprint(db, classifier, monkeypatch, tmp_path):
    path = tmp_path / "photo.jpg"
    path.write_bytes(b"not an image")
    photo = add_photo(db, path)

    response = classify_photo(db, photo, monkeypatch)

    assert response.failed == 0 and response.classified == 1
    db.rollback()
    # Stays NULL so the gallery's backfill can still decide what to do with it
    assert db.get(WMPhoto, photo.id).visual_signature is None


@pytest.fixture
def wm_service(db, monkeypatch):
    company_id = uuid4()
    upload = SimpleNamespace(file_path="wm/photo.jpg", file_id="file-1", thumbnail_url=None, folder_path="wm")
    monkeypatch.setattr(
        service_module.StorageFactory, "get_instance",
        lambda *args: SimpleNamespace(upload=lambda **kwargs: upload),
    )
    service = object.__new__(WaterMitigationService)
    service.session = db
    service.photo_repo = SQLitePhotoRepository(db)
    service.job_repo = SimpleNamespace(
        get_by_id=lambda job_id: {"company_id": company_id, "companycam_project_id": "7"}
    )
    return service


# ---- What a job's results look like together

SPOT = compute_visual_signature(image_bytes())


def reading(state, number, taken="2026-12-07T17:40:52", **extra):
    category = f"reading-{state}"
    return {"category": category, "confidence": 0.9, "version": RESULT_VERSION, **extra, "metadata": {
        "meter_visible": True, "meter_reading": number, "moisture_state": state, "taken_at": taken}}


@pytest.fixture
def job(db):
    """Adds photos of one job with their cached AI results; returns the job id and a function."""
    job_id = uuid4()

    def add(ai_result, category=None, signature=SPOT):
        photo = WMPhoto(job_id=job_id, file_name="a.jpg", file_path="a.jpg", mime_type="image/jpeg",
                        source="manual_upload", visual_signature=signature, category=category,
                        captured_date=datetime(2026, 12, 12, 12))
        db.add(photo)
        db.flush()
        db.add(PhotoAnalysisCache(photo_id=photo.id, ai_result=ai_result))
        db.commit()
        return str(photo.id)

    return job_id, add


def test_job_results_mark_shots_of_one_spot_that_disagree(db, job):
    job_id, add = job
    wet, dry = add(reading("wet", "21.3")), add(reading("dry", "LO"))
    other_day = add(reading("dry", "8.1", taken="2026-12-09T10:00:00"))

    results = {r["photo_id"]: r for r in api.get_ai_results_for_job(job_id, service=None, db=db)["results"]}

    assert results[wet]["spot_group"] == results[dry]["spot_group"] == 1
    assert results[wet]["needs_review"] and "21.3" in results[wet]["review_reason"] and "LO" in results[dry]["review_reason"]
    assert "needs_review" not in results[other_day]
    # Worked out on reading; what is stored stays the photo's own
    assert all("needs_review" not in c.ai_result for c in db.query(PhotoAnalysisCache))


def test_job_results_keep_one_shot_of_a_spot_for_each_state(db, job):
    job_id, add = job
    lo, high, wet = add(reading("dry", "LO")), add(reading("dry", "9.8")), add(reading("wet", "21.3"))
    agreeing = [add(reading("dry", n, taken="2026-12-09T10:00:00")) for n in ("6.6", "5.8")]

    results = {r["photo_id"]: r for r in ai_classification_service.get_job_results(db, job_id)}

    # The spare one needs no decision; the two that disagree still do
    assert results[high]["category"] == "uncategorized" and not results[high]["needs_review"]
    assert "reads LO" in results[high]["spare_reason"]
    assert all(results[i]["needs_review"] and "spare_reason" not in results[i] for i in (lo, wet))
    assert [results[i]["category"] for i in agreeing] == ["uncategorized", "reading-dry"]


def test_results_filed_by_day_are_not_offered_again(db, job):
    job_id, add = job
    old = add({"category": "day-3", "confidence": 0.9, "metadata": {"meter_visible": True, "meter_reading": "86"}})
    demolition = add({"category": "demolition", "confidence": 0.9, "metadata": {"meter_visible": False}})

    results = {r["photo_id"]: r for r in ai_classification_service.get_job_results(db, job_id)}

    assert results[old]["category"] == "uncategorized" and results[old]["needs_review"]
    assert results[demolition]["category"] == "demolition" and "needs_review" not in results[demolition]
    # The old meter result is read again; the other one is still good
    assert ai_classification_service.get_cached_result(db, old) is None
    assert ai_classification_service.get_cached_result(db, demolition)["category"] == "demolition"


def apply_ai(db, photo_id):
    service = SimpleNamespace(
        photo_repo=SQLitePhotoRepository(db), snapshot_photo_categories=lambda ids: [],
        relocate_report_photos_for_category_change=lambda *args: 0,
    )
    return asyncio.run(api.apply_ai_classification(photo_id, service=service, db=db, current_staff=None))


def test_applying_leaves_a_photo_that_needs_a_person(db, job):
    _, add = job
    wet, _ = add(reading("wet", "21.3"), "day-1"), add(reading("dry", "LO"))
    unclear = add(reading("wet", "24.0", needs_review=True, review_reason="bar is green"), signature=None)
    fine = add(reading("dry", "6.5"), "day-3", signature=None)

    for photo_id in (wet, unclear):
        with pytest.raises(api.HTTPException) as refused:
            apply_ai(db, photo_id)
        assert refused.value.status_code == 409
    assert db.query(WMPhoto).filter(WMPhoto.id == wet).one().category == "day-1"
    assert apply_ai(db, fine)["applied_category"] == "reading-dry"


def test_a_spare_shot_loses_its_category(db, job, monkeypatch):
    _, add = job
    add(reading("dry", "LO"), "reading-dry")
    spares = [add(reading("dry", number), "day-3") for number in ("9.8", "10.1")]
    apply_ai(db, spares[0])

    monkeypatch.setattr(api, "require_photos", lambda *args: None)
    service = SimpleNamespace(
        snapshot_photo_categories=lambda ids: [], relocate_report_photos_for_category_change=lambda *args: 0)
    api.bulk_set_categories(
        api.BulkSetCategoriesRequest(updates=[{"photo_id": spares[1], "category": "uncategorized"}]),
        service=service, db=db, current_staff=None)

    # Empty, which is what the Uncategorized filter looks for
    assert [db.query(WMPhoto).filter(WMPhoto.id == i).one().category for i in spares] == ["", ""]


@pytest.mark.parametrize("tags", [[], ["Kitchen"]])
def test_save_companycam_photo_returns_the_record(db, wm_service, tags):
    saved = asyncio.run(wm_service.save_companycam_photo(
        job_id=uuid4(),
        photo_bytes=image_bytes(),
        filename="companycam_1.jpg",
        companycam_photo_id="1",
        companycam_tags=tags,
    ))

    assert isinstance(saved, WMPhoto)
    assert db.query(WMPhotoCategory).filter(WMPhotoCategory.photo_id == saved.id).count() == len(tags)


ORIGINAL = image_bytes((9, 9, 9))


def sync(wm_service, monkeypatch, photo_ids, tags=(), job_id=None):
    class FakeCompanyCam:
        def __init__(self, **kwargs):
            pass

        def get_photo_url(self, photo_id):
            return f"https://cc/{photo_id}/original.jpg"

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def list_project_photos(self, project_id, page, per_page):
            return [{"id": i, "uris": [{"type": "web", "uri": f"https://cc/{i}.jpg"}], "tags": list(tags)}
                    for i in photo_ids]

        async def get_project_videos_as_media(self, project_id, strict=False):
            return []

        async def download_photo(self, url):
            return ORIGINAL if url.endswith("/original.jpg") else image_bytes()

    async def no_status(*args, **kwargs):
        return None

    monkeypatch.setattr("app.domains.integrations.companycam.client.CompanyCamClient", FakeCompanyCam)
    monkeypatch.setattr("app.core.cache.get_cache", lambda: SimpleNamespace(get=no_status, set=no_status))
    # Classifying synced photos is opt-in (a paid call per photo), on top of AI being enabled
    monkeypatch.setattr(settings, "AUTO_CLASSIFY_SYNCED_PHOTOS", True)
    monkeypatch.setattr(settings, "ENABLE_INTEGRATIONS", True)
    monkeypatch.setattr(settings, "COMPANYCAM_API_KEY", "test-key")
    result = asyncio.run(wm_service.sync_companycam_photos(job_id or uuid4()))
    assert result["errors"] == []
    return result


def test_companycam_sync_saves_fingerprint_tags_and_ai_category(db, wm_service, classifier, monkeypatch):
    result = sync(wm_service, monkeypatch, [101], tags=["Kitchen"])

    assert result["synced_count"] == 1
    assert classifier == [ORIGINAL]
    db.commit()
    photo = db.query(WMPhoto).one()
    assert photo.visual_signature == compute_visual_signature(image_bytes())
    assert photo.category == "reading-wet"
    assert db.query(WMPhotoCategory).filter(WMPhotoCategory.photo_id == photo.id).count() == 1
    assert db.query(PhotoAnalysisCache).filter(PhotoAnalysisCache.photo_id == photo.id).count() == 1


@pytest.mark.parametrize("second, categories", [
    (reading("dry", "LO"), [None, None]),
    (reading("wet", "22.0"), [None, "reading-wet"]),
    (reading("wet", "22.0", taken="2026-12-09T10:00:00"), ["reading-wet", "reading-wet"]),
    (reading("wet", "24.0", needs_review=True), ["reading-wet", None]),
])
def test_companycam_sync_does_not_file_spare_readings_or_ones_that_need_a_person(
        db, wm_service, classifier, monkeypatch, second, categories):
    answers = [reading("wet", "21.3"), second]

    async def classify(image_data, mime_type):
        return answers.pop(0)

    monkeypatch.setattr(ai_classification_service, "classify_photo_two_phase", classify)
    sync(wm_service, monkeypatch, [101, 102])
    db.commit()
    photos = db.query(WMPhoto).order_by(WMPhoto.external_id).all()
    assert [p.category or None for p in photos] == categories
