"""
What counts as a room, and what is listed more than once.

A pantry, a closet, a foyer or a hallway belongs to the rooms around it. What's in
it is packed, carried and stored like anything else, but it isn't a room of its
own: it adds no truck loading, no trip overhead and no allowance for contents the
photos can't show.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

_SPACE_WORDS = {
    "pantry", "closet", "closets", "hall", "halls", "hallway", "hallways", "foyer", "entry", "entryway",
    "entrance", "vestibule", "corridor", "landing", "stair", "stairs", "stairway", "stairwell", "staircase",
}
_ROOM_WORDS = {
    "room", "rooms", "kitchen", "kitchenette", "bath", "bathroom", "powder", "bed", "bedroom", "living",
    "family", "dining", "sunroom", "mudroom", "office", "study", "library", "den", "laundry", "garage",
    "basement", "attic", "loft", "nursery", "playroom", "gym", "suite", "shed", "patio", "porch", "deck",
}
# "Foyer / Hallway", "Kitchen & Pantry", "Hallway (upstairs)": each part has its own head word
_NAME_PARTS = re.compile(r"[/&+,()]|\s-\s|\b(?:and|with|w)\b")


def is_room(name: Optional[str]) -> bool:
    """Whether a place is a room, by the last word that says what each part of its
    name is: a "Hall Bathroom" is, a "Kitchen Pantry" isn't, "Kitchen & Pantry" is.
    A name that says neither is a room."""
    kinds = []
    for part in _NAME_PARTS.split((name or "").lower()):
        known = [w for w in re.findall(r"[a-z]+", part) if w in _SPACE_WORDS or w in _ROOM_WORDS]
        if known:
            kinds.append(known[-1] in _ROOM_WORDS)
    return any(kinds) if kinds else True


def count_rooms(places: Iterable[Tuple[Optional[str], str]], same_name_is_one: bool) -> int:
    """How many rooms the (floor, name) places make. Photos of one room split over
    two entries are still one room; a quick estimate's three bedrooms are three."""
    places = list(places)
    rooms = [(floor, (name or "").strip().lower()) for floor, name in places if is_room(name)]
    count = len(set(rooms)) if same_name_is_one else len(rooms)
    # A job that is only a closet is still a room's worth of work
    return max(count, 1 if places else 0)


def rooms_that_count(rooms: List[Any]) -> List[Any]:
    """The rooms with something to pack, each once, without the spaces attached to
    them; what a job has only of those, or only empty rooms, still counts as one."""
    counted: Dict[Tuple[Any, str], Any] = {}
    for room in rooms:
        if room.items and is_room(room.room_name):
            counted.setdefault((room.floor, room.room_name.strip().lower()), room)
    if counted:
        return list(counted.values())
    return ([r for r in rooms if r.items] or rooms)[:1]


# ── Contents the photos can't show ───────────

_STORAGE = r"(?:cabinet|cupboard|drawer|closet|dresser|vanity|vanities|wardrobe|pantry|island|armoire)s?"
_CLOSED_STORAGE = re.compile(
    rf"\bnot visible\b|\bunseen\b"
    rf"|\b{_STORAGE}\s+contents?\b"
    rf"|\bcontents?\s+(?:of|in|inside)\b"
    rf"|(?:\b(?:in|inside|from)\b|[-–(])\s*(?:\w+\s+){{0,3}}{_STORAGE}\b",
)


def is_closed_storage_item(item) -> bool:
    """Whether a line lists what's inside cabinets, drawers or closets, which the
    room's allowance for unseen contents is for. The furniture itself isn't."""
    if item.category in ("Furniture", "Appliances"):
        return False
    notes = " ".join(filter(None, (
        getattr(item, "review_note", None), getattr(item, "special_instructions", None),
    ))).lower()
    return bool(_CLOSED_STORAGE.search((item.name or "").lower())) or "not visible" in notes


# ── The same thing listed twice ──────────────

# Rooms that open onto each other show up in each other's photos
_CLOSED_ROOMS = re.compile(r"bed|bath|powder|office|study|laundry|garage|attic|nursery|closet|pantry|suite")


def name_key(name: Optional[str]) -> str:
    """A name for telling whether two lines are the same thing: case, punctuation,
    word order and plurals don't matter."""
    words = re.findall(r"[a-z0-9]+", (name or "").lower())
    return " ".join(sorted(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words))


def possible_duplicates(rooms: List[Any]) -> List[str]:
    """Lines that may be one thing listed twice, for the estimator to look at:
    the same name twice in a room, or a large piece in two open rooms of a floor."""
    notes = []
    large: Dict[Tuple[Any, str], List[Tuple[str, str]]] = {}
    for room in rooms:
        lines: Dict[str, List[str]] = {}
        for item in room.items:
            key = name_key(item.name)
            if not key:
                continue
            lines.setdefault(key, []).append(item.name)
            if item.size in ("large", "xlarge") and not _CLOSED_ROOMS.search(room.room_name.lower()):
                places = large.setdefault((room.floor, key), [])
                if room.room_name not in [place for place, _ in places]:
                    places.append((room.room_name, item.name))
        notes += [
            f"{names[0]} is on {len(names)} lines in {room.room_name}. Remove one if it's the same piece."
            for names in lines.values() if len(names) > 1
        ]
    for places in large.values():
        if len(places) > 1:
            where = " and ".join(place for place, _ in places)
            notes.append(f"{places[0][1]} is listed in {where}. Remove one if the photos show the same piece.")
    return notes


def attached_spaces_note(rooms: List[Any]) -> Optional[str]:
    """Which listed places aren't counted as rooms"""
    names = list(dict.fromkeys(r.room_name for r in rooms if r.items and not is_room(r.room_name)))
    if not names or not any(r.items and is_room(r.room_name) for r in rooms):
        return None
    listed = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
    verb = "isn't counted as a room" if len(names) == 1 else "aren't counted as rooms"
    return f"{listed} {verb}; what's in {'it' if len(names) == 1 else 'them'} is priced."
