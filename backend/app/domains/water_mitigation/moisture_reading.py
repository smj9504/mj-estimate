"""
What a moisture meter photo says: the reading, and how dry it makes the surface.

A photo is filed by the state its reading shows (wet, drying, dry), never by a
visit day: several readings are often taken minutes apart on one visit, and which
visit a photo belongs to is a matter of when it was taken, not of the number on
the meter. Pure rules and image work - the vision calls live in
ai_classification_service.py.
"""

import io
import re
from datetime import datetime, time, timedelta
from typing import Iterable, Optional, Union

# Where the crew's meter (General, pin) turns its WET/DRY bar yellow and red, in %, by
# the mode it is in. The same 14.5 is yellow in WOOD and green in BUILDING. Filing by the
# meter's own scale keeps a photo's category in line with the colors visible in it.
SCALES = {
    "wood": (12.0, 16.0),
    "building": (17.0, 20.0),
}

# The scale ends at 50 (above it the meter shows HI) and always shows a decimal. A whole
# number this high is the humidity, or a reading that lost its decimal point.
SCALE_END = 50.0
WHOLE_NUMBER_END = 40.0

READING_CATEGORIES = {
    "wet": "reading-wet",
    "drying": "reading-drying",
    "dry": "reading-dry",
}

# Report section a reading goes to when the report has none for it
READING_SECTION_TITLES = {
    "reading-wet": "Moisture Readings - Wet",
    "reading-drying": "Moisture Readings - Drying",
    "reading-dry": "Moisture Readings - Dry",
}

# The lit segment of the WET/DRY bar closest to WET, and what it says
BAR_STATES = {"empty": "dry", "green": "dry", "yellow": "drying", "red": "wet"}

# How sure the surface has to be demolished for the photo not to be a wet area
DEMOLISHED_CONFIDENCE = 0.7

# Two shots of one spot this close together are one visit, not drying progress
SAME_VISIT = timedelta(minutes=15)

# Within seconds nobody gets far, so two shots are one spot even when the second is taken
# closer up or at another angle. That changes the picture more than SIMILAR_THRESHOLD
# allows: up to about this much on the crew's photos, against 0.8 for unrelated ones.
MOMENTS = timedelta(seconds=15)
SIMILAR_WITHIN_MOMENTS = 0.65

# Saving a report used to set every photo to noon, and a bare date is midnight
_NOT_A_CLOCK_TIME = (time(0, 0), time(12, 0))

_NUMBER = re.compile(r"(?:0|[1-9]\d{0,2})(?:\.\d)?")

Reading = Union[str, float]


def parse_reading(text: Optional[str]) -> Optional[Reading]:
    """"LO", "HI" or the number on the display. None if it isn't a reading.

    A leading zero ("07") isn't a number any meter shows: it's an LO seen upside down.
    """
    if text is None:
        return None
    # In front of LO the display moves one stroke around, which can come out as a dash
    cleaned = re.sub(r"[\s%]", "", str(text)).lstrip("-_").upper()
    if cleaned in ("LO", "L0", "LOW"):
        return "LO"
    if cleaned in ("HI", "H1", "HIGH"):
        return "HI"
    if not _NUMBER.fullmatch(cleaned):
        return None
    value = float(cleaned)
    if value > SCALE_END or (value >= WHOLE_NUMBER_END and "." not in cleaned):
        return None
    return value


def _state_on(scale: tuple[float, float], reading: float) -> str:
    yellow_from, red_from = scale
    if reading >= red_from:
        return "wet"
    return "drying" if reading >= yellow_from else "dry"


def moisture_state(
    reading: Optional[Reading], mode: Optional[str] = None, bar: Optional[str] = None
) -> Optional[str]:
    """
    "wet", "drying" or "dry"; None if it can't be told.

    Without a mode the number decides where both scales agree, and the bar where they don't.
    """
    if reading is None:
        return None
    if reading == "LO":
        return "dry"
    if reading == "HI":
        return "wet"
    if mode in SCALES:
        return _state_on(SCALES[mode], reading)
    possible = {_state_on(scale, reading) for scale in SCALES.values()}
    if len(possible) == 1:
        return possible.pop()
    return BAR_STATES.get(bar) if BAR_STATES.get(bar) in possible else None


def bar_disagrees(reading: Reading, state: str, bar: Optional[str]) -> bool:
    """
    True when the lit bar can't belong to that reading, so one of them was misread.

    Its yellow is close to its green in many photos, so mixing those two up only
    counts where it could mean that the mode was misread.
    """
    if bar not in BAR_STATES:
        return False
    if reading == "LO":
        return bar != "empty"
    if reading == "HI":
        return bar != "red"
    if bar == "empty":
        return True
    shown = BAR_STATES[bar]
    if shown == state:
        return False
    return "wet" in (shown, state) or shown in {_state_on(s, reading) for s in SCALES.values()}


def file_meter_photo(
    display_text: Optional[str],
    bar: Optional[str],
    mode: Optional[str],
    is_demolished: bool,
    demolition_confidence: float,
) -> dict:
    """
    Category of a meter photo, from what its display and surface show.

    Returns category, state, reading (as displayed) and review_reason. A
    review_reason means a person has to look before the photo is filed.
    """
    reading = parse_reading(display_text)
    state = moisture_state(reading, mode, bar)
    if state is None:
        shown = (display_text or "").strip()
        if reading is not None:
            reason = f"The meter reads {shown}, but not whether it's in WOOD or BUILDING mode"
        elif shown:
            reason = f"The meter was read as {shown}, which isn't a moisture reading"
        else:
            reason = "The meter display couldn't be read"
        return {"category": "uncategorized", "state": None, "reading": shown or None, "review_reason": reason}

    shown = reading if isinstance(reading, str) else str(display_text).strip().rstrip("% ")
    demolished = is_demolished and demolition_confidence >= DEMOLISHED_CONFIDENCE
    # A high reading on a surface nobody has opened up is where the water is.
    # A dry one is a dry one on any surface.
    category = READING_CATEGORIES[state] if state == "dry" or demolished else "wet-area"
    reason = None
    if bar_disagrees(reading, state, bar):
        in_mode = f" in {mode.upper()} mode" if mode in SCALES else ""
        reason = f"The meter was read as {shown}{in_mode}, but its WET/DRY bar is {bar}"
    return {"category": category, "state": state, "reading": shown, "review_reason": reason}


def meter_rotations(
    image_data: bytes,
    box: Optional[dict] = None,
    box_image_size: Optional[tuple[int, int]] = None,
    max_size: int = 640,
) -> list[bytes]:
    """
    The meter in four copies, each a further quarter turn, as JPEGs.

    Meters get held sideways and upside down, where 9.8 reads as 86 and LO as 07,
    so the reader is shown every way up and picks the one whose labels are upright.

    Args:
        box: x0/y0/x1/y1 of the meter in an image of box_image_size. The cut is made
            from the full-size photo. Without a usable box the whole photo is used.
    """
    from PIL import Image, ImageOps

    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_data))).convert("RGB")
    area = _crop_area(img.size, box, box_image_size)
    if area:
        img = img.crop(area)
    else:
        max_size = max(max_size, 1024)
    img.thumbnail((max_size, max_size), Image.LANCZOS)

    copies = []
    for turn in (None, Image.Transpose.ROTATE_90, Image.Transpose.ROTATE_180, Image.Transpose.ROTATE_270):
        buf = io.BytesIO()
        (img.transpose(turn) if turn is not None else img).save(buf, format="JPEG", quality=90)
        copies.append(buf.getvalue())
    return copies


def _crop_area(
    size: tuple[int, int],
    box: Optional[dict],
    box_image_size: Optional[tuple[int, int]],
) -> Optional[tuple[int, int, int, int]]:
    """The box in the full-size photo with a margin, or None if it can't be right."""
    if not box or not box_image_size:
        return None
    width, height = size
    sent_width, sent_height = box_image_size
    try:
        x0, x1 = sorted((float(box["x0"]), float(box["x1"])))
        y0, y1 = sorted((float(box["y0"]), float(box["y1"])))
    except (KeyError, TypeError, ValueError):
        return None
    x0, x1 = (min(max(v, 0), sent_width) * width / sent_width for v in (x0, x1))
    y0, y1 = (min(max(v, 0), sent_height) * height / sent_height for v in (y0, y1))
    if x1 - x0 < width * 0.03 or y1 - y0 < height * 0.03:
        return None
    # The box is only roughly right, and a cut-off digit is worse than some background
    margin = 0.25 * max(x1 - x0, y1 - y0)
    return (
        int(max(x0 - margin, 0)), int(max(y0 - margin, 0)),
        int(min(x1 + margin, width)), int(min(y1 + margin, height)),
    )


def taken_at(image_data: bytes) -> Optional[datetime]:
    """
    When the camera took the photo (its own local time), from the image itself.

    None when the image doesn't name its camera: photos added to CompanyCam from a phone's
    gallery carry the time they were added, dozens of them within a few seconds.
    """
    from PIL import Image

    try:
        exif = Image.open(io.BytesIO(image_data)).getexif()
        if not (exif.get(271) or exif.get(272)):  # Make, Model
            return None
        value = exif.get_ifd(0x8769).get(36867)  # DateTimeOriginal
        return datetime.strptime(value, "%Y:%m:%d %H:%M:%S") if value else None
    except Exception:
        return None


def _apart(first: dict, second: dict) -> bool:
    """True when two photos are known to be from different visits."""
    if first["taken_at"] and second["taken_at"]:
        times = first["taken_at"], second["taken_at"]
    else:
        # The stored date is UTC for some sources, so it's never compared with the camera's
        times = first["captured_date"], second["captured_date"]
        if any(t is None or t.time() in _NOT_A_CLOCK_TIME for t in times):
            return False
    return abs(times[0] - times[1]) > SAME_VISIT


def _same_spot(first: dict, second: dict, distance: float) -> bool:
    from .photo_similarity import SIMILAR_THRESHOLD

    if _apart(first, second):
        return False
    if distance <= SIMILAR_THRESHOLD:
        return True
    times = first["taken_at"], second["taken_at"]
    return all(times) and abs(times[0] - times[1]) <= MOMENTS and distance <= SIMILAR_WITHIN_MOMENTS


def find_spots(shots: Iterable[dict]) -> list[list[dict]]:
    """
    Groups of two or more shots of one spot on one visit.

    The same spot on another visit is left out: there, a lower reading is what drying
    looks like.

    shots: dicts with photo_id, state, reading, visual_signature, taken_at (from the
        image, or None) and captured_date (as stored, or None).
    """
    from .photo_similarity import SIGNATURE_LENGTH, _distance_matrix

    usable = [
        s for s in shots
        if s["state"] and s["visual_signature"] and len(s["visual_signature"]) == SIGNATURE_LENGTH
    ]
    if len(usable) < 2:
        return []

    parent = list(range(len(usable)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    distances = _distance_matrix([s["visual_signature"] for s in usable])
    for a in range(len(usable)):
        for b in range(a + 1, len(usable)):
            if _same_spot(usable[a], usable[b], distances[a, b]):
                parent[find(a)] = find(b)

    groups: dict[int, list[dict]] = {}
    for index, shot in enumerate(usable):
        groups.setdefault(find(index), []).append(shot)
    return [g for g in groups.values() if len(g) > 1]


def disagrees(spot: list[dict]) -> bool:
    """
    True when the shots of one spot read differently dry.

    21.3, LO and 14.7 seconds apart on the same wood is a pin that wasn't seated, not
    three stages of drying, so none of them can be filed by its number alone.
    """
    return len({s["state"] for s in spot}) > 1


def _value(shot: dict) -> float:
    reading = parse_reading(shot["reading"])
    return {"LO": float("-inf"), "HI": float("inf")}.get(reading, reading)


def spare_shots(spot: list[dict]) -> dict[str, dict]:
    """
    photo_id of each shot its spot can do without -> the shot kept in its place.

    One shot is kept for each state: the lowest reading of the dry ones, the highest of
    the wet ones, the middle one of those between. A doubtful shot is neither kept nor
    spare, since its number may be misread.
    """
    spares = {}
    for state in ("wet", "drying", "dry"):
        alike = sorted((s for s in spot if s["state"] == state and not s["doubtful"]), key=_value)
        if len(alike) < 2:
            continue
        kept = {"wet": alike[-1], "drying": alike[len(alike) // 2], "dry": alike[0]}[state]
        spares.update({s["photo_id"]: kept for s in alike if s is not kept})
    return spares
