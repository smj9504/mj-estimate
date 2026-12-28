"""Meter photos are filed by what the display shows, and unsure ones are left to a person; no AI calls."""
import asyncio
import io
import json
import sys
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.water_mitigation import moisture_reading as mr
from app.domains.water_mitigation.ai_classification_service import (
    CLASSIFICATION_PROMPT,
    METER_READING_PROMPT,
    RESULT_VERSION,
    SURFACE_PROMPT,
    AIClassificationService,
    is_outdated,
)
from app.domains.water_mitigation.photo_similarity import (
    SIMILAR_THRESHOLD,
    _distance_matrix,
    compute_visual_signature,
)


@pytest.mark.parametrize("display, mode, state", [
    # Readings and bar colors seen on the crew's photos
    ("LO", "wood", "dry"), ("_LO", "wood", "dry"), ("L0", None, "dry"), ("HI", "building", "wet"),
    ("6.5", "wood", "dry"), ("9.8 %", "wood", "dry"), ("11.9", "wood", "dry"),
    ("12.7", "wood", "drying"), ("14.7", "wood", "drying"), ("16.7", "wood", "wet"), ("21.3", "wood", "wet"),
    ("14.5", "building", "dry"), ("16.9", "building", "dry"), ("17.0", "building", "drying"),
    ("20.1", "building", "wet"), ("44.1", "wood", "wet"),
    # 9.8 and LO upside down, the humidity, and nothing at all
    ("86", "wood", None), ("07", "wood", None), ("44", "wood", None), ("54.0", "wood", None),
    ("", "wood", None), (None, "wood", None), ("blurry", "wood", None),
])
def test_state_follows_the_meters_own_scale(display, mode, state):
    assert mr.moisture_state(mr.parse_reading(display), mode) == state


@pytest.mark.parametrize("reading, bar, state", [
    (9.8, None, "dry"), (23.0, None, "wet"),
    (14.5, "yellow", "drying"), (14.5, "green", "dry"), (18.0, "red", "wet"), (18.0, "yellow", "drying"),
    (14.5, None, None), (14.5, "red", None),
])
def test_without_the_mode_the_bar_decides_where_the_scales_differ(reading, bar, state):
    assert mr.moisture_state(reading, None, bar) == state


@pytest.mark.parametrize("display, demolished, category", [
    ("LO", True, "reading-dry"), ("6.5", False, "reading-dry"),
    ("14.5", True, "reading-drying"), ("23.0", True, "reading-wet"), ("HI", True, "reading-wet"),
    ("14.5", False, "wet-area"), ("HI", False, "wet-area"),
])
def test_category_follows_the_reading_and_the_surface(display, demolished, category):
    filed = mr.file_meter_photo(display, None, "wood", demolished, 0.9)
    assert filed["category"] == category and filed["review_reason"] is None


def test_an_unsure_demolition_counts_as_an_intact_surface():
    assert mr.file_meter_photo("23.0", "red", "wood", True, 0.6)["category"] == "wet-area"


@pytest.mark.parametrize("display, mode, bar, agrees", [
    ("LO", "wood", "empty", True), ("9.8", "wood", "green", True), ("14.7", "wood", "yellow", True),
    ("14.7", "building", "green", True), ("18.9", "wood", "red", True), ("23.0", "wood", "red", True),
    ("HI", "wood", "red", True), ("21.3", "wood", None, True),
    # Yellow taken for green, or the other way round
    ("9.8", "wood", "yellow", True), ("18.0", "building", "green", True),
    # 8.8 read as 18.8, 23.0 as 12.3, LO as 17 or 24
    ("18.8", "wood", "green", False), ("12.3", "wood", "red", False), ("17", "wood", "empty", False),
    ("24.0", "wood", "empty", False), ("LO", "wood", "red", False), ("HI", "wood", "empty", False),
    # The mode misread
    ("14.7", "building", "yellow", False), ("14.7", "wood", "green", False), ("18.9", "building", "red", False),
])
def test_a_number_its_bar_contradicts_needs_a_person(display, mode, bar, agrees):
    assert (mr.file_meter_photo(display, bar, mode, True, 0.9)["review_reason"] is None) == agrees


@pytest.mark.parametrize("display, mode, reason", [
    ("86", "wood", "isn't a moisture reading"), (None, "wood", "couldn't be read"), ("14.5", None, "WOOD or BUILDING"),
])
def test_an_unreadable_display_is_not_guessed(display, mode, reason):
    filed = mr.file_meter_photo(display, None, mode, True, 0.9)
    assert filed["category"] == "uncategorized" and reason in filed["review_reason"]


# ---- Same spot, same visit

def jpeg(color=(200, 40, 40), size=(400, 300), taken=None, orientation=None, mark=None, camera="iPhone 17 Pro") -> bytes:
    img = Image.new("RGB", size, "white")
    ImageDraw.Draw(img).rectangle(mark or (0, 0, size[0] // 2, size[1]), fill=color)
    exif = img.getexif()
    if taken:
        exif.get_ifd(0x8769)[36867] = taken.strftime("%Y:%m:%d %H:%M:%S")
        if camera:
            exif[272] = camera
    if orientation:
        exif[274] = orientation
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=95, exif=exif)
    return buf.getvalue()


SPOT = compute_visual_signature(jpeg())
CLOSER_UP = compute_visual_signature(jpeg(mark=(0, 60, 330, 300)))
ELSEWHERE = compute_visual_signature(jpeg((20, 20, 160), mark=(100, 150, 400, 300)))
AT = datetime(2026, 12, 7, 17, 40, 52)


def shot(photo_id, state, taken=None, captured=None, signature=SPOT, reading=None, doubtful=False):
    return {"photo_id": photo_id, "state": state, "visual_signature": signature, "reading": reading,
            "taken_at": taken, "captured_date": captured, "doubtful": doubtful}


def unstable(*shots):
    return [sorted(s["photo_id"] for s in group) for group in mr.find_spots(shots) if mr.disagrees(group)]


def test_shots_seconds_apart_that_disagree_are_one_group():
    assert unstable(
        shot("a", "wet", AT), shot("b", "dry", AT + timedelta(seconds=3)), shot("c", "drying", AT + timedelta(seconds=5)),
        shot("d", "dry", AT, signature=ELSEWHERE),
    ) == [["a", "b", "c"]]


def test_a_closer_shot_seconds_later_is_the_same_spot():
    # The joist on the crew's photos: 24.8, then 14.9, LO and 8.8 within half a minute, reframed each time
    distance = float(_distance_matrix([SPOT, CLOSER_UP])[0, 1])
    assert SIMILAR_THRESHOLD < distance <= mr.SIMILAR_WITHIN_MOMENTS
    wet, dry = shot("a", "wet", AT), partial(shot, "b", "dry", signature=CLOSER_UP)
    assert unstable(wet, dry(AT + timedelta(seconds=10))) == [["a", "b"]]
    # A minute later it can be the next stud, and a stored date isn't exact enough to tell
    assert unstable(wet, dry(AT + timedelta(seconds=60))) == []
    assert unstable(shot("a", "wet", None, AT), dry(None, AT)) == []


def test_shots_that_agree_are_not_a_problem():
    assert unstable(shot("lo", "dry", AT), shot("6.5", "dry", AT)) == []


@pytest.mark.parametrize("state, readings, kept", [
    ("dry", ["9.8", "LO", "10.1"], "LO"),
    ("dry", ["9.8", "5.8"], "5.8"),
    ("wet", ["21.3", "24.0", "HI"], "HI"),
    ("wet", ["9.0", "24.0"], "24.0"),
    ("drying", ["14.9", "12.7", "14.0"], "14.0"),
    ("dry", ["LO", "LO"], "LO"),
])
def test_one_shot_of_a_spot_is_kept_for_each_state(state, readings, kept):
    shots = [shot(str(n), state, AT, reading=r) for n, r in enumerate(readings)]
    spares = mr.spare_shots(shots)
    assert len(spares) == len(shots) - 1
    assert {s["reading"] for s in spares.values()} == {kept}
    assert [s["reading"] for s in shots if s["photo_id"] not in spares] == [kept]


def test_each_state_of_a_spot_keeps_its_own_shot_and_doubtful_ones_wait():
    # The crew's first stud
    readings = [("wet", "23.0"), ("drying", "14.8"), ("dry", "9.8"), ("dry", "LO"), ("dry", "10.1")]
    spares = mr.spare_shots([shot(r, state, AT, reading=r) for state, r in readings])
    assert {i: s["reading"] for i, s in spares.items()} == {"9.8": "LO", "10.1": "LO"}
    # 24.0 may be a misread, so it neither replaces 21.3 nor is replaced by it
    assert mr.spare_shots([shot("a", "wet", reading="21.3"), shot("b", "wet", reading="24.0", doubtful=True)]) == {}


def test_the_same_spot_on_another_visit_is_drying():
    assert unstable(shot("a", "wet", AT), shot("b", "dry", AT + timedelta(days=2))) == []
    assert unstable(shot("a", "wet", None, AT), shot("b", "dry", None, AT + timedelta(days=2))) == []


def test_dates_a_report_rewrote_do_not_make_two_visits():
    noon = datetime(2026, 12, 12, 12)
    assert unstable(shot("a", "wet", None, noon), shot("b", "dry", None, noon + timedelta(days=2))) == [["a", "b"]]
    # The camera's own time wins over the rewritten one
    assert unstable(shot("a", "wet", AT, noon), shot("b", "dry", AT, noon + timedelta(days=2))) == [["a", "b"]]


def test_shots_without_a_reading_or_fingerprint_are_left_out():
    assert unstable(shot("a", None, AT), shot("b", "dry", AT), shot("c", "wet", AT, signature="")) == []


# ---- Images

def test_taken_at_reads_the_camera_time():
    assert mr.taken_at(jpeg(taken=AT)) == AT
    assert mr.taken_at(jpeg()) is None
    assert mr.taken_at(b"not an image") is None
    # Added to CompanyCam from a gallery: the time is when it was added
    assert mr.taken_at(jpeg(taken=AT, camera=None)) is None


def test_the_close_up_is_cut_from_the_full_size_photo_and_turned_four_ways():
    # A red block at 2000-2400 x 1000-1600 of a 4000 x 3000 photo the model saw at 1280 x 960
    photo = jpeg(size=(4000, 3000), mark=(2000, 1000, 2400, 1600))
    copies = [Image.open(io.BytesIO(c)) for c in mr.meter_rotations(
        photo, {"x0": 640, "y0": 320, "x1": 768, "y1": 512}, (1280, 960))]
    # The block plus a quarter of its longer side around it: 700 x 900
    assert [c.size for c in copies] == [(498, 640), (640, 498), (498, 640), (640, 498)]
    red, green, _ = copies[0].getpixel((249, 320))
    assert red > 150 and green < 90
    assert copies[0].getpixel((5, 5))[1] > 200


def test_a_photo_stored_sideways_is_turned_upright_first():
    # Orientation 6: shown turned a quarter clockwise, so 400 x 300 is really 300 x 400
    copies = mr.meter_rotations(jpeg(orientation=6))
    assert Image.open(io.BytesIO(copies[0])).size == (300, 400)


@pytest.mark.parametrize("box", [None, {"x0": 5, "y0": 5, "x1": 6, "y1": 6}, {"x0": 1}, {"x0": "a", "y0": 0, "x1": 1, "y1": 1}])
def test_without_a_usable_box_the_whole_photo_is_read(box):
    assert Image.open(io.BytesIO(mr.meter_rotations(jpeg(), box, (400, 300))[0])).size == (400, 300)


# ---- The steps together, with the model's answers given

LOOK = {
    "category": "moisture-reading", "confidence": 0.9,
    "metadata": {
        "meter_visible": True, "meter_box": {"x0": 10, "y0": 10, "x1": 200, "y1": 200},
        "is_demolished": True, "demolition_confidence": 0.95, "surface_description": "exposed stud",
        "equipment_count": 0, "equipment_status": None, "mold_visible": False,
    },
}


def look(category="moisture-reading", **metadata):
    return {**LOOK, "category": category, "metadata": {**LOOK["metadata"], **metadata}}


def display(reading, bar=None, found=True, mode="wood"):
    return {"display_found": found, "upright_copy": "A", "reading": reading, "bar": bar, "mode": mode}


def classify(first, *readings, surface=None, monkeypatch):
    """The result, and which prompts were sent with how many images."""
    service, calls, readings = AIClassificationService(), [], list(readings)

    async def vision(prompt, schema, images, note="", max_output_tokens=1024):
        calls.append((prompt, len(images)))
        answer = first if prompt is CLASSIFICATION_PROMPT else surface if prompt is SURFACE_PROMPT else readings.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return json.dumps(answer)

    monkeypatch.setattr(service, "enabled", True)
    monkeypatch.setattr(service, "_call_vision", vision)
    return asyncio.run(service.classify_photo_two_phase(jpeg(taken=AT))), calls


def test_a_meter_photo_is_read_up_close_and_filed_by_its_reading(monkeypatch):
    result, calls = classify(look(), display("LO", "empty"), monkeypatch=monkeypatch)
    assert calls == [(CLASSIFICATION_PROMPT, 1), (METER_READING_PROMPT, 4)]
    assert result["category"] == "reading-dry" and "needs_review" not in result
    assert result["metadata"]["meter_reading"] == "LO" and result["metadata"]["meter_mode"] == "wood"
    assert result["metadata"]["taken_at"] == AT.isoformat()
    assert not is_outdated(result)


def test_a_missed_close_up_falls_back_to_the_whole_photo(monkeypatch):
    result, calls = classify(look(), display(None, found=False), display("14.7", "yellow"), monkeypatch=monkeypatch)
    assert result["category"] == "reading-drying" and len(calls) == 3


@pytest.mark.parametrize("answer", [display(None), display("86", "green"), RuntimeError("timeout")])
def test_a_display_that_cannot_be_read_goes_to_a_person(answer, monkeypatch):
    result, _ = classify(look(), answer, monkeypatch=monkeypatch)
    assert result["category"] == "uncategorized" and result["needs_review"] and result["review_reason"]


def test_an_unsure_surface_is_looked_at_again_only_when_it_matters(monkeypatch):
    unsure = look(demolition_confidence=0.6)
    intact = {"surface_type": "intact", "surface_description": "painted drywall", "confidence": 0.9}
    bare = {"surface_type": "demolished", "surface_description": "exposed stud", "confidence": 0.9}
    assert classify(unsure, display("23.0"), surface=intact, monkeypatch=monkeypatch)[0]["category"] == "wet-area"
    assert classify(unsure, display("23.0"), surface=bare, monkeypatch=monkeypatch)[0]["category"] == "reading-wet"
    result, calls = classify(unsure, display("LO"), monkeypatch=monkeypatch)
    assert result["category"] == "reading-dry" and SURFACE_PROMPT not in [p for p, _ in calls]


def test_photos_that_are_not_about_the_meter_keep_their_category(monkeypatch):
    result, calls = classify(look("demolition", meter_visible=False, meter_box=None), monkeypatch=monkeypatch)
    assert result["category"] == "demolition" and len(calls) == 1
    # A meter lying around in a containment shot, with nothing on its display
    result, _ = classify(look("containment"), display(None), monkeypatch=monkeypatch)
    assert result["category"] == "containment" and "needs_review" not in result
    result, calls = classify(look(mold_visible=True), monkeypatch=monkeypatch)
    assert result["category"] == "uncategorized" and len(calls) == 1


def test_a_failed_first_look_is_reported_as_an_error(monkeypatch):
    result, _ = classify(RuntimeError("no provider"), monkeypatch=monkeypatch)
    assert result["error"] == "no provider"


@pytest.mark.parametrize("cached, outdated", [
    ({"category": "day-3", "metadata": {"meter_visible": True}}, True),
    ({"category": "wet-area", "metadata": {"meter_visible": True}}, True),
    ({"category": "demolition", "metadata": {"meter_visible": False}}, False),
    ({"category": "reading-dry", "metadata": {"meter_visible": True}, "version": RESULT_VERSION}, False),
    (None, False),
])
def test_only_older_meter_results_are_outdated(cached, outdated):
    assert is_outdated(cached) is outdated
