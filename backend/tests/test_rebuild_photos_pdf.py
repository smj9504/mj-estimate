"""Rebuild photos to PDF: uploads mixed with photos already on the claim (its WM
jobs' photos and its own photo files), on in-memory SQLite and local files."""
import json
import sqlite3
import sys
import threading
import uuid
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.datastructures import UploadFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app.main  # noqa: F401  registers every model
from app.common.services import document_resources
from app.domains.client.models import Claim, Client
from app.domains.company.models import Company
from app.domains.file.models import File as FileRecord
from app.domains.rebuild import api as rebuild_api
from app.domains.rebuild.models import RebuildCompletionDoc, RebuildContractor, RebuildProject
from app.domains.rebuild.service import RebuildService
from app.domains.storage import optimization
from app.domains.water_mitigation.models import WaterMitigationJob, WMPhoto


@compiles(JSONB, 'sqlite')
def _jsonb_on_sqlite(type_, compiler, **kw):
    return 'JSON'


# The base repository hands a uuid-looking string column a UUID, which Postgres
# takes as text and SQLite refuses
sqlite3.register_adapter(uuid.UUID, str)


@pytest.fixture
def db(monkeypatch, tmp_path):
    engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    for model in (Client, Claim, Company, RebuildContractor, RebuildProject, RebuildCompletionDoc,
                  WaterMitigationJob, WMPhoto, FileRecord):
        model.__table__.create(engine)
    make = sessionmaker(bind=engine)
    database = SimpleNamespace(get_session=make, get_readonly_session=make)
    monkeypatch.setattr(rebuild_api, '_get_service', lambda: RebuildService(database=database))
    monkeypatch.setattr(rebuild_api, '_require_project', lambda *a: None)

    saved = {}

    def fake_upload(path, filename, **kw):
        saved['path'] = Path(path)
        saved['pdf'] = Path(path).read_bytes()
        saved['filename'] = filename
        return {'file_url': f'local/{filename}', 'file_path': filename}
    monkeypatch.setattr('app.common.utils.storage_helpers.upload_path_to_storage', fake_upload)

    s = make()
    s.saved = saved
    s.tmp = tmp_path
    yield s
    s.close()


def jpeg(size, color='red', orientation=None) -> bytes:
    out = BytesIO()
    img = Image.new('RGB', size, color)
    if orientation:
        exif = Image.Exif()
        exif[0x0112] = orientation
        img.save(out, format='JPEG', exif=exif)
    else:
        img.save(out, format='JPEG')
    return out.getvalue()


def make_project(s, property_address=None, **client_address):
    client = Client(id=uuid.uuid4(), display_name='Pat Homeowner', owners=[], **client_address)
    claim = Claim(id=uuid.uuid4(), client_id=client.id, claim_number='CLM-1')
    project = RebuildProject(id=uuid.uuid4(), claim_id=claim.id, title='Rebuild - 12 Oak St', status='pending',
                             property_address=property_address)
    s.add_all([client, claim, project])
    s.commit()
    return project, claim


def add_wm_photo(s, claim_id, size=(300, 400), trashed=False, name='wm.jpg'):
    job = s.query(WaterMitigationJob).filter_by(claim_id=claim_id).first()
    if job is None:
        job = WaterMitigationJob(id=uuid.uuid4(), claim_id=claim_id, property_address='12 Oak St', status='lead')
        s.add(job)
        s.commit()
    path = s.tmp / f'{uuid.uuid4()}.jpg'
    path.write_bytes(jpeg(size, 'blue'))
    photo = WMPhoto(id=uuid.uuid4(), job_id=job.id, source='companycam', file_name=name,
                    file_path=str(path), mime_type='image/jpeg', is_trashed=trashed)
    s.add(photo)
    s.commit()
    return photo


def add_claim_file(s, claim_id, size=(500, 300), name='done.jpg'):
    path = s.tmp / f'{uuid.uuid4()}.jpg'
    path.write_bytes(jpeg(size, 'green'))
    record = FileRecord(id=str(uuid.uuid4()), filename=name, original_name=name, content_type='image/jpeg',
                        size=path.stat().st_size, context='claim', context_id=str(claim_id),
                        url=str(path), storage_provider='local', is_active=True)
    s.add(record)
    s.commit()
    return record


def upload(data: bytes, name='phone.jpg') -> UploadFile:
    return UploadFile(file=BytesIO(data), filename=name)


def make_pdf(s, project, photos=None, pages=None, rotations=None,
             doc_type='completion_photo', title='Completion Photos'):
    return rebuild_api.photos_to_pdf(
        project_id=str(project.id), photos=photos, pages=json.dumps(pages) if pages is not None else '',
        rotations=json.dumps(rotations or {}), doc_type=doc_type, title=title,
        db=s, current_staff=None,
    )


def pdf_pages(data: bytes):
    from pypdf import PdfReader
    return PdfReader(BytesIO(data)).pages


def shapes(page):
    out = []
    for image in page.images:
        w, h = image.image.size
        out.append('portrait' if h > w else 'landscape')
    return sorted(out)


def test_uploads_and_claim_photos_make_one_pdf_in_the_chosen_order_two_to_a_page(db):
    project, claim = make_project(db)
    wm = add_wm_photo(db, claim.id)
    done = add_claim_file(db, claim.id)

    doc = make_pdf(db, project, photos=[upload(jpeg((400, 300)))], pages=[
        {'source': 'claim', 'id': done.id},
        {'source': 'wm', 'id': str(wm.id)},
        {'upload': 0},
    ])

    assert doc['doc_type'] == 'completion_photo'
    pages = pdf_pages(db.saved['pdf'])
    # The first two share a page, the third has the last one to itself; each
    # keeps its photo's shape
    assert [shapes(p) for p in pages] == [['landscape', 'portrait'], ['landscape']]


def test_uploads_alone_still_work_without_a_page_order(db):
    project, _ = make_project(db)
    make_pdf(db, project, photos=[upload(jpeg((400, 300))), upload(jpeg((300, 400))), upload(jpeg((40, 30)))])
    assert len(pdf_pages(db.saved['pdf'])) == 2


def test_every_page_has_the_address_on_top_and_its_number_below(db):
    project, _ = make_project(db, property_address='12 Oak St, Springfield, IL 62701')
    doc = make_pdf(db, project, photos=[upload(jpeg((400, 300))) for _ in range(5)])

    pages = pdf_pages(db.saved['pdf'])
    assert len(pages) == 3
    for n, page in enumerate(pages, 1):
        text = page.extract_text()
        assert '12 Oak St, Springfield, IL 62701' in text
        assert 'Completion Photos' in text
        assert f'Page {n} of 3' in text
    # Named by the address, downloaded and attached under it
    assert doc['file_name'] == '12 Oak St, Springfield, IL 62701 - Completion Photos.pdf'
    assert db.saved['filename'] == doc['file_name']


def test_without_a_project_address_the_clients_is_used(db):
    project, _ = make_project(db, address='7 Elm Ave', city='Dayton', state='OH', zipcode='45402')
    doc = make_pdf(db, project, photos=[upload(jpeg((400, 300)))])
    assert '7 Elm Ave' in pdf_pages(db.saved['pdf'])[0].extract_text()
    assert doc['file_name'].startswith('7 Elm Ave')
    assert doc['file_name'].endswith(' - Completion Photos.pdf')


def test_with_no_address_at_all_the_title_heads_the_page_and_names_the_file(db):
    project, _ = make_project(db)
    doc = make_pdf(db, project, photos=[upload(jpeg((400, 300)))])
    assert 'Completion Photos' in pdf_pages(db.saved['pdf'])[0].extract_text()
    assert doc['file_name'] == 'Completion Photos.pdf'


def test_a_photographed_paper_document_keeps_a_page_to_itself(db):
    project, _ = make_project(db, property_address='12 Oak St')
    doc = make_pdf(db, project, photos=[upload(jpeg((300, 400))), upload(jpeg((300, 400)))],
                   doc_type='coc', title='Certificate of Completion')
    pages = pdf_pages(db.saved['pdf'])
    assert len(pages) == 2
    assert '12 Oak St' in pages[1].extract_text()
    assert doc['file_name'] == '12 Oak St - Certificate of Completion.pdf'


def test_the_file_name_drops_what_a_file_name_cant_hold():
    name = RebuildService._photo_pdf_file_name('12 Oak St #3', 'Before/After: "final"?')
    assert name == '12 Oak St #3 - Before After final.pdf'


def test_a_title_in_another_script_stays_on_the_doc_but_storage_gets_ascii(db):
    project, _ = make_project(db, property_address='12 Oak St')
    doc = make_pdf(db, project, photos=[upload(jpeg((400, 300)))], title='완료 사진')
    assert doc['file_name'] == '12 Oak St - 완료 사진.pdf'
    assert db.saved['filename'] == '12 Oak St.pdf'


def test_the_pdf_opens_under_its_name(db, monkeypatch):
    project, _ = make_project(db, property_address='12 Oak St, Springfield, IL 62701')
    doc = make_pdf(db, project, photos=[upload(jpeg((400, 300)))], title='완료 사진')
    pdf = db.saved['pdf']
    monkeypatch.setattr('app.domains.storage.factory.StorageFactory.get_instance',
                        lambda *a: SimpleNamespace(download=lambda *a, **k: pdf))

    response = rebuild_api.serve_completion_doc_pdf(str(project.id), str(doc['id']))

    disposition = response.headers['content-disposition']
    assert disposition.startswith('inline; filename="12 Oak St, Springfield, IL 62701 -')
    assert "filename*=UTF-8''12%20Oak%20St%2C%20Springfield%2C%20IL%2062701%20-%20%EC%99%84" in disposition
    assert response.body == pdf


def test_a_trashed_photo_or_another_claims_photo_is_refused(db):
    project, claim = make_project(db)
    trashed = add_wm_photo(db, claim.id, trashed=True)
    _, other_claim = make_project(db)
    elsewhere = add_claim_file(db, other_claim.id)

    for ref in ({'source': 'wm', 'id': str(trashed.id)}, {'source': 'claim', 'id': elsewhere.id}):
        with pytest.raises(HTTPException) as err:
            make_pdf(db, project, pages=[ref])
        assert err.value.status_code == 400
        assert 'no longer on this claim' in err.value.detail
    assert 'pdf' not in db.saved


def test_a_page_pointing_past_the_uploads_is_refused(db):
    project, _ = make_project(db)
    with pytest.raises(HTTPException) as err:
        make_pdf(db, project, photos=[upload(jpeg((40, 30)))], pages=[{'upload': 1}])
    assert err.value.status_code == 400


def test_a_phone_photo_comes_out_upright_and_then_turned_as_asked():
    # Stored 400x200 with EXIF "rotate 90": the browser shows it 200x400
    upright, size = RebuildService._photo_page_jpeg(jpeg((400, 200), orientation=6), 0)
    assert size == (200, 400)
    turned, size = RebuildService._photo_page_jpeg(jpeg((400, 200), orientation=6), 90)
    assert size == (400, 200)


def test_a_large_photo_is_shrunk_for_its_page():
    _, size = RebuildService._photo_page_jpeg(jpeg((4000, 3000)), 0)
    assert max(size) == RebuildService.PDF_PHOTO_PX


# ---------------------------------------------------------------------------
# On a server with 512MB: one build at a time, a page at a time
# ---------------------------------------------------------------------------

def test_a_second_build_is_refused_while_one_is_going(db, monkeypatch):
    """The browser gave up on a long build and it was started again: both at
    once took the server down"""
    project, claim = make_project(db)
    done = add_claim_file(db, claim.id)
    project_id, page = str(project.id), {'source': 'claim', 'id': done.id}
    real = Path(done.url).read_bytes()
    second = {}

    def start_again():
        try:
            rebuild_api._get_service().photos_to_pdf(
                project_id, [('p.jpg', lambda: real)], {}, 'completion_photo', 'Completion Photos')
        except Exception as e:
            second['error'] = e

    def read(record):
        again = threading.Thread(target=start_again)
        again.start()
        again.join(10)
        return real
    monkeypatch.setattr('app.domains.pack_calculation.packing_photos._stored_file_bytes', read)

    make_pdf(db, project, pages=[page])

    assert isinstance(second['error'], document_resources.DocumentResourceError)
    assert db.query(RebuildCompletionDoc).count() == 1


def test_a_busy_server_answers_503_not_400(db, monkeypatch):
    project, _ = make_project(db)

    def busy(*a):
        raise document_resources.DocumentResourceError('Another document or email is being processed.')
    monkeypatch.setattr(RebuildService, 'photos_to_pdf', busy)

    with pytest.raises(HTTPException) as err:
        make_pdf(db, project, photos=[upload(jpeg((40, 30)))])
    assert err.value.status_code == 503
    assert 'Another document' in err.value.detail


def test_no_database_session_is_held_while_photos_are_read(db, monkeypatch):
    project, claim = make_project(db)
    done = add_claim_file(db, claim.id)
    real = Path(done.url).read_bytes()
    sessions, held = [db], []
    make = rebuild_api._get_service().database.get_session

    def get_session():
        sessions.append(make())
        return sessions[-1]
    database = SimpleNamespace(get_session=get_session, get_readonly_session=get_session)
    monkeypatch.setattr(rebuild_api, '_get_service', lambda: RebuildService(database=database))

    def read(record):
        held.extend(s.in_transaction() for s in sessions)
        return real
    monkeypatch.setattr('app.domains.pack_calculation.packing_photos._stored_file_bytes', read)

    make_pdf(db, project, pages=[{'source': 'claim', 'id': done.id}])

    assert held == [False, False]  # the request's and the service's


def test_short_memory_while_a_photo_is_read_isnt_called_a_bad_photo(db, monkeypatch):
    project, _ = make_project(db)

    def load():
        raise document_resources.DocumentResourceError('insufficient memory')
    with pytest.raises(document_resources.DocumentResourceError):
        rebuild_api._get_service().photos_to_pdf(
            str(project.id), [('p.jpg', load)], {}, 'completion_photo', 'Completion Photos')


def test_the_photos_go_in_as_the_jpegs_they_are(db):
    project, _ = make_project(db, property_address='12 Oak St')
    photo = jpeg((400, 300), 'orange')
    make_pdf(db, project, photos=[upload(photo)])

    expected = RebuildService._photo_page_jpeg(photo, 0)[0].getvalue()
    # Not as ReportLab's ASCII85 text, a quarter larger
    assert expected in db.saved['pdf']


def test_a_photo_is_drawn_inside_its_slot_above_its_label(db):
    import fitz
    project, _ = make_project(db, property_address='12 Oak St')
    make_pdf(db, project, photos=[upload(jpeg((400, 300), c)) for c in ('red', 'blue')], pages=[
        {'upload': 0, 'caption': 'First one'}, {'upload': 1, 'caption': 'Second one'},
    ])
    with fitz.open(stream=db.saved['pdf'], filetype='pdf') as pdf:
        page = pdf[0]
        boxes = sorted((fitz.Rect(i['bbox']) for i in page.get_image_info()), key=lambda r: r.y0)
        labels = [page.search_for(t)[0] for t in ('First one', 'Second one')]
    assert len(boxes) == 2
    for box, label in zip(boxes, labels):
        assert box.width / box.height == pytest.approx(4 / 3, abs=0.01)
        assert (box.x0 + box.x1) / 2 == pytest.approx(306, abs=0.5)  # centred
        assert box.y1 <= label.y0 + 2 < box.y1 + 20
    assert 54 < boxes[0].y0 and labels[0].y1 < boxes[1].y0 and labels[1].y1 < 792 - 36


def test_the_working_file_is_gone_afterwards_even_when_the_upload_fails(db, monkeypatch):
    project, _ = make_project(db)
    make_pdf(db, project, photos=[upload(jpeg((40, 30)))])
    assert not db.saved['path'].exists()

    def fail(path, **kw):
        db.saved['path'] = Path(path)
        assert db.saved['path'].exists()
        raise RuntimeError('storage is down')
    monkeypatch.setattr('app.common.utils.storage_helpers.upload_path_to_storage', fail)
    with pytest.raises(HTTPException) as err:
        make_pdf(db, project, photos=[upload(jpeg((40, 30)))])
    assert err.value.status_code == 500
    assert not db.saved['path'].exists()


# ---------------------------------------------------------------------------
# Decoding photos, here and as they are uploaded
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('size', [(4032, 3024), (3024, 4032)])
def test_a_phone_photo_is_decoded_at_a_reduced_scale(size):
    with Image.open(BytesIO(jpeg(size))) as img:
        optimization.draft_to_fit(img, (1920, 1920))
        assert img.size == (size[0] // 2, size[1] // 2)


def test_a_photo_that_already_fits_is_not_reduced():
    with Image.open(BytesIO(jpeg((1600, 1200)))) as img:
        optimization.draft_to_fit(img, (1920, 1920))
        assert img.size == (1600, 1200)


def test_an_uploaded_phone_photo_still_comes_out_upright_at_full_stored_size():
    out, info = optimization.ImageOptimizer.optimize(BytesIO(jpeg((4032, 3024), orientation=6)))
    with Image.open(out) as img:
        assert img.size == (1440, 1920)
    assert info['original_dimensions'] == '4032x3024'
    assert info['optimized_format'] == 'WebP'


def heic(size) -> bytes:
    out = BytesIO()
    Image.new('RGB', size, 'teal').save(out, format='HEIF')
    return out.getvalue()


def test_photos_are_decoded_one_at_a_time(monkeypatch):
    class Lock:
        taken = 0

        def __enter__(self):
            self.taken += 1

        def __exit__(self, *a):
            return False
    lock = Lock()
    monkeypatch.setattr(optimization, 'PHOTO_DECODE_LOCK', lock)

    optimization.ImageOptimizer.optimize(BytesIO(jpeg((2400, 1800))))
    assert lock.taken == 1
    optimization.heic_to_jpeg(heic((640, 480)))
    assert lock.taken == 2
    RebuildService._photo_page_jpeg(jpeg((640, 480)), 0)
    assert lock.taken == 3
    # Shrunk in the browser already: kept as it is, nothing to wait for
    optimization.ImageOptimizer.optimize(BytesIO(jpeg((1600, 1200))))
    assert lock.taken == 3


def test_a_heic_too_big_for_the_memory_left_is_refused_before_it_is_decoded(monkeypatch):
    data = heic((4000, 3000))  # 12MP takes about 103MB, and 48MB is kept free
    monkeypatch.setattr(document_resources, 'memory_headroom', lambda: 100 * document_resources.MIB)
    with pytest.raises(document_resources.DocumentResourceError):
        optimization.heic_to_jpeg(data)
    with pytest.raises(document_resources.DocumentResourceError):
        RebuildService._photo_page_jpeg(data, 0)

    monkeypatch.setattr(document_resources, 'memory_headroom', lambda: 200 * document_resources.MIB)
    with Image.open(BytesIO(optimization.heic_to_jpeg(data))) as img:
        assert (img.format, img.size) == ('JPEG', (4000, 3000))


def test_more_than_the_cap_is_refused(db):
    project, _ = make_project(db)
    pages = [('p.jpg', lambda: jpeg((10, 10)))] * (RebuildService.MAX_PDF_PHOTOS + 1)
    with pytest.raises(ValueError, match='up to'):
        rebuild_api._get_service().photos_to_pdf(str(project.id), pages, {}, 'completion_photo', 'Completion Photos')


def test_project_detail_lists_the_claims_wm_jobs_and_client(db):
    project, claim = make_project(db)
    add_wm_photo(db, claim.id)
    detail = rebuild_api._get_service().get_project(str(project.id))
    assert detail['client_id'] == str(claim.client_id)
    assert [j['property_address'] for j in detail['wm_jobs']] == ['12 Oak St']


# ---------------------------------------------------------------------------
# Room by room: each room starts a page under its name, each photo labelled
# ---------------------------------------------------------------------------

def test_layout_without_rooms_fills_pages_in_order():
    layout = RebuildService.photo_pdf_layout(['', '', ''], 2)
    assert [p['photos'] for p in layout] == [[0, 1], [2]]
    assert all(p['room'] == '' for p in layout)


def test_layout_starts_each_room_on_its_own_page():
    rooms = ['Kitchen', 'Kitchen', 'Kitchen', 'Bathroom', 'Hall']
    layout = RebuildService.photo_pdf_layout(rooms, 2)
    assert [(p['room'], p['continued'], p['photos']) for p in layout] == [
        ('Kitchen', False, [0, 1]),
        ('Kitchen', True, [2]),
        ('Bathroom', False, [3]),
        ('Hall', False, [4]),
    ]


def test_labels_count_each_rooms_photos_and_add_the_caption():
    labels = RebuildService.photo_labels(
        ['Kitchen', 'Kitchen', 'Bathroom', ''],
        ['', 'New cabinets installed', '', 'Front of house'],
    )
    assert labels == [
        'Kitchen · 1 of 2',
        'Kitchen · 2 of 2 - New cabinets installed',
        'Bathroom · 1 of 1',
        'Front of house',
    ]


def test_a_pdf_by_room_heads_each_page_with_its_room_and_labels_the_photos(db):
    project, claim = make_project(db, property_address='12 Oak St')
    done = add_claim_file(db, claim.id)
    # Different colours: the PDF keeps one copy of identical images
    make_pdf(db, project, photos=[upload(jpeg((400, 300), c)) for c in ('red', 'yellow', 'purple')], pages=[
        {'upload': 0, 'room': 'Kitchen'},
        {'upload': 1, 'room': 'Kitchen', 'caption': 'New   cabinets\ninstalled'},
        {'upload': 2, 'room': 'Kitchen'},
        {'source': 'claim', 'id': done.id, 'room': 'Bathroom'},
    ])

    pages = pdf_pages(db.saved['pdf'])
    texts = [p.extract_text() for p in pages]
    assert len(pages) == 3
    assert 'Kitchen' in texts[0] and 'Kitchen · 1 of 3' in texts[0]
    assert 'Kitchen · 2 of 3 - New cabinets installed' in texts[0]
    assert 'Kitchen (continued)' in texts[1] and 'Kitchen · 3 of 3' in texts[1]
    assert 'Bathroom · 1 of 1' in texts[2]
    assert 'Page 3 of 3' in texts[2]
    assert [len(p.images) for p in pages] == [2, 1, 1]


def test_a_caption_alone_prints_under_its_photo_without_room_pages(db):
    project, _ = make_project(db, property_address='12 Oak St')
    make_pdf(db, project, photos=[upload(jpeg((400, 300))) for _ in range(2)], pages=[
        {'upload': 0, 'caption': 'Front of house'}, {'upload': 1},
    ])
    pages = pdf_pages(db.saved['pdf'])
    assert len(pages) == 1
    assert 'Front of house' in pages[0].extract_text()
