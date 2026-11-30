"""
A rough scope of work from the carrier's estimate, for a rebuild project's
completion paperwork (COC, the completion package for the carrier).

The estimate PDF is read into rooms and their lines
(insurance_extraction/parsers/xactimate_reference_parser.parse_estimate).
Each room's lines are sorted into trades and each line is cut down to what
is done to what ("Replace baseboard", "Paint walls & ceiling"), so a room
reads as its name and one line of work:

    Kitchen
    Replace drywall, Paint walls & ceiling, Replace vinyl flooring

A bedroom's closet is part of the bedroom, not a room of its own (owner,
2026-11-30).

It is a draft: the office reads it against the PDF and edits it before it
is saved on the project. Water mitigation lines (drying equipment, wet
tear-out) and labor minimums are left out; they are not rebuild work.
Nor is what every job has: the contents moved out and back, the floors
protected, debris hauled, the cleaning, supervision, permits and fees,
temporary facilities and equipment.
"""

import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

# Trades in the order the work is done; a line goes to the first that
# matches its description
TRADES: List[Tuple[str, re.Pattern]] = [(name, re.compile(rx, re.IGNORECASE)) for name, rx in [
    ("Contents", r"\bcontents?\b|content manipulation|pack[- ]?out|move out"),
    ("Protection", r"\bprotect|\bmask\b|\bmasking\b"),
    ("Demolition & debris", r"\bdebris\b|\bhaul\b|dumpster|\bdemolition\b|\bdemo\b|tear ?out"),
    ("Cleaning", r"\bclean"),
    ("Framing & subfloor", r"\bfram(e|ing)\b|\bstuds?\b|\bjoists?\b|subfloor|sheathing|\bosb\b|plywood|\bheader\b"),
    ("Insulation", r"insulation|\bbatts?\b|vapor barrier"),
    # Before Paint: drywall lines read "... ready for paint"
    ("Drywall", r"drywall|sheetrock|gypsum|\btexture\b|plaster|tape joint|acoustic ceiling|popcorn"),
    ("Paint", r"\bpaint|\bseal\b|\bseal/|\bprime\b|\bprimer\b|\bstain\b"),
    ("Cabinets & countertops", r"cabinet|vanit|countertop|\bcounter\b|backsplash|\bisland\b"),
    # Before Plumbing and Electrical: "Range - electric", "Dishwasher - supply line"
    ("Appliances", r"appliance|refrigerator|dishwasher|\brange\b|microwave|\boven\b|cooktop|washer|dryer|range hood"),
    # Not a vinyl window or siding, whatever it's made of
    ("Flooring", r"^(?!.*\b(?:windows?|siding|soffit|fascia|shutters?)\b).*?"
                 r"(?:floor(?![- ]mount)|carpet|\bpad\b|laminate|hardwood|\bvinyl\b|\blvp\b|\blvt\b|\bplank\b"
                 r"|underlayment|transition strip|\bthreshold\b|\bstair tread|\bstair riser)"),
    ("Tile", r"\btile\b|\bgrout|mortar bed|cement board|backer\s*board|durock|hardibacker|"
             r"waterproof(?:ing)? membrane|uncoupling membrane|schluter|bullnose"),
    ("Trim", r"baseboard|\bbase shoe\b|quarter round|\bcasing\b|\bcrown\b|\bmolding\b|\bmoulding\b|\btrim\b|chair rail"
             r"|window stool|\bstool\b|\bapron\b"),
    ("Doors", r"\bdoors?\b|\bjamb\b|\bbifold\b|\bhinge|\blockset|\bdoor knob"),
    ("Windows & coverings", r"\bwindow|\bblinds?\b|\bshades?\b|\bshutters?\b|curtain|drapery|\bscreen\b"),
    ("Plumbing", r"plumb|toilet|\bsink\b|faucet|\btub\b|bathtub|shower|water heater|supply line|p-trap|\bdrain\b"
                 r"|garbage disposal|angle stop"),
    ("Electrical", r"electric|outlet|receptacle|\bswitch|light fixture|\blight\b|\bfixture\b|smoke detector|ceiling fan"
                   r"|\bgfci\b|\bwiring\b|\bbreaker\b|exhaust fan|bath fan"),
    ("HVAC", r"\bhvac\b|\bduct|\bregister\b|\bvent\b|furnace|air handler|\bheat|\bthermostat|\bgrille\b"),
    ("Mirrors & accessories", r"mirror|towel|toilet paper holder|medicine cabinet|shower rod|\bhook\b|grab bar"),
    ("Roofing & exterior", r"\broof|shingle|gutter|downspout|siding|soffit|fascia|flashing"),
]]
GENERAL = "General"

# How a room reads: the order the work is done in, which is not always the
# order a line is matched in (an appliance line is matched before Electrical)
DISPLAY_ORDER = [
    "Contents", "Protection", "Demolition & debris", "Framing & subfloor", "Insulation",
    "Drywall", "Paint", "Cabinets & countertops", "Flooring", "Tile", "Trim", "Doors",
    "Windows & coverings", "Plumbing", "Electrical", "HVAC", "Appliances",
    "Mirrors & accessories", "Roofing & exterior", GENERAL, "Cleaning",
]

# Not rebuild work: drying equipment, wet tear-out, monitoring
_MITIGATION = re.compile(
    r"dehumidif|air mover|air scrubber|negative air|anti-?microbial|moisture (?:meter|mapping|reading)|"
    r"water extraction|extract water|\bextraction\b|equipment setup|\bmonitoring\b|"
    r"(?:tear ?out|remove|cut)\b.*\bwet\b|\bdrying\b|hepa vacuum|mold remediation",
    re.IGNORECASE,
)
_LABOR_MIN = re.compile(r"labor minimum|minimum charge", re.IGNORECASE)

# What every job has, around the work rather than in it: supervision, permits
# and fees, plans, a temporary toilet or power, storage, equipment brought in
# (owner, 2026-11-25: "what you'd expect needn't be listed")
_JOB_OVERHEAD = re.compile(
    r"supervision|project manage|\bpermits?\b|\btaxes\b|\bfees?\b|\binsurance\b|"
    r"\bplans?\b|drawings?\b|blueprint|"
    r"temporary|temp\.? (?:toilet|power|heat|fence)|portable toilet|porta-?(?:potty|john)|"
    r"storage (?:container|trailer|unit|pod)|cargo container|job-?site (?:trailer|storage|container)|"
    r"moving (?:van|truck)|equipment (?:rental|delivery|charge|setup)|scaffold|lift rental|"
    r"mobiliz|trip charge|travel|per diem|dust control|"
    r"overhead(?! door)|\bprofit\b|sales tax",
    re.IGNORECASE,
)

# Appendix sections that are not rebuild work
_SKIP_SECTIONS = re.compile(r"^(labor minimums applied|water mitigation)$", re.IGNORECASE)

# What is done, at the front ("R&R Baseboard") or the end ("Mirror - Detach & reset")
_ACTIONS = [
    ("replace", r"r\s*&\s*r|remove\s*(?:&|and)\s*replace|replace"),
    ("detach", r"(?:detach|remove)\s*(?:&|and)\s*reset"),
    ("remove", r"remove|tear\s*out"),
    ("install", r"install|material only|labor only"),
]
_PREFIX = [(key, re.compile(rf"^(?:{rx})\b[\s\-:]*", re.IGNORECASE)) for key, rx in _ACTIONS]
_SUFFIX = [(key, re.compile(rf"\s*-\s*(?:{rx})\s*$", re.IGNORECASE)) for key, rx in _ACTIONS]
# Detach & reset reads as D&R, as on the estimate's own shorthand (owner, 2026-11-25)
DETACH_RESET = "D&R"
_VERB = {"replace": "Replace", "detach": DETACH_RESET, "remove": "Remove", "install": ""}

_PAINT_VERB = re.compile(
    r"^\s*(?:(?:seal|primer|prime|paint|stain|finish|then|and|the)\b|[&/\-])\s*", re.IGNORECASE)
_COATS = re.compile(r"\b(?:once|twice|one coat|two coats|three coats|\d+\s*coats?)\b", re.IGNORECASE)


def _tidy(text: str) -> str:
    text = re.sub(r"\([^)]*\)", " ", text)       # (sheet goods), (per LF)
    text = text.replace("*", " ")
    text = re.sub(r"\s+", " ", text).strip(" -,;:.")
    return text


def _lower_first(text: str) -> str:
    """'Baseboard' -> 'baseboard', but 'LVP' and '1/2" drywall' stay"""
    if len(text) > 1 and text[0].isupper() and text[1].islower():
        return text[0].lower() + text[1:]
    return text


def _cap_first(text: str) -> str:
    return text[:1].upper() + text[1:] if text else text


def split_action(description: str) -> Tuple[str, str]:
    """(action, object) of an estimate line: 'R&R Baseboard - 3 1/4"' ->
    ('replace', 'Baseboard'). action is replace | detach | remove | install,
    install when the line names none (a new item)."""
    desc = re.sub(r"\s+", " ", description or "").strip()
    action = "install"
    for key, rx in _PREFIX:
        m = rx.match(desc)
        if m:
            action, desc = key, desc[m.end():]
            break
    else:
        for key, rx in _SUFFIX:
            m = rx.search(desc)
            if m:
                action, desc = key, desc[:m.start()]
                break
    # The item, without its size and grade: 'Baseboard - 3 1/4"' -> 'Baseboard'
    obj = _tidy(re.split(r"\s+-\s+|\s+–\s+", desc, maxsplit=1)[0])
    # Nor its qualifier: 'Window screen, 1 - 9 SF' -> 'Window screen'
    obj = _tidy(obj.split(", ", 1)[0])
    return action, obj


def trade_of(description: str) -> str:
    for name, rx in TRADES:
        if rx.search(description or ""):
            return name
    return GENERAL


# Trades every rebuild has, so the scope doesn't list them (owner, 2026-11-25):
# the contents moved out and back, the floors and surfaces protected, the
# tear-out hauled away, the cleaning when it's done
UNLISTED_TRADES = {"Contents", "Protection", "Demolition & debris", "Cleaning"}


# A price added to another line ("Add for lazy susan"): part of that item
_ADD_ON = re.compile(r"^\s*(?:add(?:'l|itional)?\s+(?:for|on)\b|additional (?:charge|cost) for\b)", re.IGNORECASE)


def is_rebuild_line(description: str) -> bool:
    """A line the scope lists: not water mitigation, a labor minimum, work
    every rebuild has (UNLISTED_TRADES) or the job's overhead"""
    desc = description or ""
    return (
        bool(desc.strip())
        and not _MITIGATION.search(desc)
        and not _LABOR_MIN.search(desc)
        and not _JOB_OVERHEAD.search(desc)
        and not _ADD_ON.match(desc)
        and trade_of(desc) not in UNLISTED_TRADES
    )


# The surfaces a paint line is read as, in the order they are listed: the
# estimate's wording ("Seal/prime (1 coat) then paint (1 coat) the surface
# area", "part of the walls") says no more than that (owner, 2026-11-25)
PAINT_SURFACES = [
    ("walls", re.compile(r"\bwalls?\b", re.IGNORECASE)),
    ("ceiling", re.compile(r"\bceilings?\b", re.IGNORECASE)),
    ("baseboard", re.compile(r"baseboard|\bbase\b(?! shoe)", re.IGNORECASE)),
    ("trim", re.compile(r"\btrim\b|casing|crown|quarter round|base shoe|shoe mo(?:u)?ld|chair rail|"
                        r"door opening|\bjambs?\b|molding|moulding", re.IGNORECASE)),
    ("doors", re.compile(r"\bdoors?\b(?! opening)|door slab", re.IGNORECASE)),
    ("windows", re.compile(r"\bwindows?\b", re.IGNORECASE)),
    ("cabinets", re.compile(r"cabinet", re.IGNORECASE)),
    ("railing", re.compile(r"railing|handrail|balust", re.IGNORECASE)),
    ("floor", re.compile(r"\bfloors?\b", re.IGNORECASE)),
]
# A surface named only this way says nothing: it is left out
_VAGUE_SURFACE = re.compile(r"surface|\barea\b|paint|\bseal|prime|\brest\b|repair", re.IGNORECASE)


def paint_surfaces(description: str) -> List[str]:
    """The standard surfaces a paint line covers: 'Seal/prime then paint the
    walls and ceiling' -> ['walls', 'ceiling']. A line that names none reads
    as its own words when they are short and say something, else as nothing."""
    found = [name for name, rx in PAINT_SURFACES if rx.search(description or "")]
    if found:
        return found
    other = _paint_surface(description)
    if other and len(other.split()) <= 3 and not _VAGUE_SURFACE.search(other):
        return [other]
    return []


def _paint_surface(description: str) -> str:
    """'Seal/prime then paint the walls twice (3 coats)' -> 'walls'"""
    desc = re.split(r"\s+-\s+", re.sub(r"\s+", " ", description or "").strip(), maxsplit=1)[0]
    obj = desc
    while True:
        m = _PAINT_VERB.match(obj)
        if not m or not m.end():
            break
        obj = obj[m.end():]
    obj = _COATS.sub(" ", obj)
    obj = re.sub(r"\bonly\b", " ", obj, flags=re.IGNORECASE)
    obj = _tidy(obj)
    return _lower_first(obj) if obj else ""


# Trades read as one phrase per action, and two or more items detached &
# reset by the trade's name: "D&R appliances" (owner, 2026-11-25)
COLLECTIVE = {
    "Tile": "tile", "Trim": "trim", "Doors": "doors", "Windows & coverings": "window coverings",
    "Appliances": "appliances", "Plumbing": "plumbing fixtures",
    "Electrical": "electrical fixtures",
}


def _verb_of(acts: set) -> str:
    if "replace" in acts or ("remove" in acts and "install" in acts):
        return "replace"
    return next(a for a in ("detach", "remove", "install") if a in acts)


def _and_list(items: List[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} & {items[-1]}"


# An item named by the work done to it, not a thing to put in
_WORK_NAME = re.compile(
    r"^(?:regrout|reglaze|refinish|resurface|reseal|recaulk|reattach|resecure|retexture|"
    r"seal|caulk|clean|repair|patch|apply|grind|level|prep|texture|float|skim)\b", re.IGNORECASE)


def _collective_phrases(trade: str, order: List[str], actions: Dict[str, set], names: Dict[str, str]) -> List[str]:
    """'Replace sink & angle stop valve', 'D&R plumbing fixtures'"""
    groups: Dict[str, List[str]] = {}
    for key in order:
        if _WORK_NAME.match(names[key]):
            # Named by the work it is ("Regrout tile"): it reads as itself
            groups.setdefault("work", []).append(_lower_first(names[key]))
            continue
        verb = _verb_of(actions[key])
        # A new sink or range in a rebuild takes the old one's place
        groups.setdefault("replace" if verb == "install" else verb, []).append(_lower_first(names[key]))
    words = {"replace": "Replace", "install": "Install", "remove": "Remove", "detach": DETACH_RESET}
    out = []
    for verb in ("replace", "install", "remove", "work", "detach"):
        items = groups.get(verb)
        if not items:
            continue
        if verb == "work":
            out.append(_cap_first(_and_list(items)))
        elif verb == "detach" and len(items) > 1:
            out.append(f"{DETACH_RESET} {COLLECTIVE[trade]}")
        else:
            out.append(f"{words[verb]} {_and_list(items)}")
    return out


# Trades whose lines are parts of a few things: each thing reads once, with
# one action ("Replace cabinetry", "Replace cabinet panels", "Cabinet knob or
# pull" -> "Replace cabinets") (owner, 2026-11-25). First match wins.
PART_GROUPS: Dict[str, List[Tuple[str, re.Pattern]]] = {
    "Insulation": [(name, re.compile(rx, re.IGNORECASE)) for name, rx in [
        ("vapor barrier", r"vapor|moisture barrier|\bpoly\b"),
        ("insulation", r"."),
    ]],
    "Cabinets & countertops": [(name, re.compile(rx, re.IGNORECASE)) for name, rx in [
        ("countertop", r"counter\s*top|\bcounter\b|vanity top|backsplash|side\s*splash|\btop\b"),
        ("vanity", r"vanit"),
        ("cabinets", r"cabinet|knob|\bpull\b|hinge|toe kick|filler|end panel|hardware|\bisland\b"),
    ]],
}


def _part_phrases(groups: List[Tuple[str, re.Pattern]], order: List[str], actions: Dict[str, set],
                  names: Dict[str, str]) -> List[str]:
    """One phrase per thing: replaced when any of it is (a part put in new
    with it goes with that), else detached & reset, else removed"""
    seen: List[str] = []
    acts: Dict[str, set] = {}
    for key in order:
        name = next((g for g, rx in groups if rx.search(names[key])), _lower_first(names[key]))
        if name not in acts:
            seen.append(name)
            acts[name] = set()
        acts[name] |= actions[key]
    out = []
    for name in seen:
        a = acts[name]
        if "replace" in a or ("remove" in a and "install" in a):
            verb = "Replace"
        elif "detach" in a:
            verb = DETACH_RESET
        elif "remove" in a:
            verb = "Remove"
        else:
            verb = "Replace"  # put in new in a rebuild: the old one's place
        out.append(f"{verb} {name}")
    return out


_DRYWALL_FINISH = re.compile(r"texture|popcorn|acoustic|\btape\b|\bfloat|skim|corner bead", re.IGNORECASE)


def _drywall_phrases(order: List[str], actions: Dict[str, set], names: Dict[str, str]) -> List[str]:
    """'Replace drywall': the board once, whatever its thickness; its finish
    (texture, tape) goes with it unsaid (owner, 2026-11-25), and only finish
    work alone reads as itself. The board once,
    whatever its thickness, with its finish (owner, 2026-11-25)"""
    board: set = set()
    finish: List[str] = []
    for key in order:
        name = names[key]
        if _DRYWALL_FINISH.search(name):
            part = "acoustic ceiling texture" if re.search(r"acoustic|popcorn", name, re.IGNORECASE) else (
                "texture" if re.search(r"texture", name, re.IGNORECASE) else _lower_first(name))
            if part not in finish:
                finish.append(part)
        else:
            board |= actions[key]
    if not board:
        return [_cap_first(_and_list(finish))] if finish else []
    if "replace" in board or "install" in board:
        verb = "Replace"
    elif "detach" in board:
        verb = DETACH_RESET
    else:
        verb = "Remove"
    line = f"{verb} drywall"
    return [line]


def _trade_phrases(trade: str, descriptions: Iterable[str]) -> List[str]:
    """What is done in a trade, each item once, in the estimate's order.
    An item both removed and put in new reads as replaced."""
    if trade == "Paint":
        found: List[str] = []
        for d in descriptions:
            for surface in paint_surfaces(d):
                if surface.lower() not in {s.lower() for s in found}:
                    found.append(surface)
        rank = {name: i for i, (name, _) in enumerate(PAINT_SURFACES)}
        return sorted(found, key=lambda x: rank.get(x, len(rank)))

    order: List[str] = []
    actions: Dict[str, set] = {}
    names: Dict[str, str] = {}
    for d in descriptions:
        action, obj = split_action(d)
        if not obj:
            continue
        key = obj.lower()
        if key not in actions:
            order.append(key)
            actions[key] = set()
            names[key] = obj
        actions[key].add(action)

    if trade in COLLECTIVE:
        return _collective_phrases(trade, order, actions, names)
    if trade in PART_GROUPS:
        return _part_phrases(PART_GROUPS[trade], order, actions, names)
    if trade == "Drywall":
        return _drywall_phrases(order, actions, names)

    out = []
    for key in order:
        acts = actions[key]
        obj = names[key]
        if _WORK_NAME.match(obj):
            # Named by the work it is ("Texture drywall"): it reads as itself
            out.append(_cap_first(obj))
            continue
        if "replace" in acts or "install" in acts:
            # Put in new in a rebuild: in the old one's place
            verbs = ["replace"]
        else:
            verbs = [a for a in ("detach", "remove") if a in acts]
        for verb in verbs:
            out.append(_cap_first(f"{_VERB[verb]} {_lower_first(obj)}"))
    return out


# What goes in with a new floor: read as part of the Flooring line
# ("Replace solid wood flooring" says the vapor barrier and quarter round) rather
# than lines of their own (owner, 2026-11-25)
_FLOOR_PART = re.compile(
    r"quarter round|base shoe|shoe mo(?:u)?ld|transition|threshold|reducer|t-mo(?:u)?ld|stair nose|"
    r"underlayment|vapor barrier|moisture barrier|\bpad\b|floor prep|floor leveling|self-level|"
    r"\bfelt\b|\bpoly\b|sleepers?\b",
    re.IGNORECASE,
)
# Paint that only touches trim goes with the floor too; walls or ceilings make it a paint job
_TRIM_SURFACES = {"baseboard", "trim"}
# Words a flooring line can do without: "pre-finished solid wood flooring" -> "solid wood flooring"
_FLOOR_WORDS = [
    (re.compile(r"\bpre-?finished\s+", re.IGNORECASE), ""),
    (re.compile(r"\bfloor covering\b", re.IGNORECASE), "flooring"),
    (re.compile(r"\s+-\s+simulated wood flooring\b", re.IGNORECASE), ""),
]


def _floor_part(trade: str, description: str, trim_paint_only: bool) -> bool:
    if trade == "Paint":
        return trim_paint_only
    if trade in ("Flooring", "Trim", "Insulation") and _FLOOR_PART.search(description):
        return True
    action, obj = split_action(description)
    return trade == "Trim" and action == "detach" and bool(re.search(r"baseboard", obj, re.IGNORECASE))


def _floor_part_phrase(trade: str, description: str) -> str:
    if trade == "Paint":
        surfaces = paint_surfaces(description)
        return f"paint {_and_list(surfaces)}" if surfaces else ""
    action, obj = split_action(description)
    obj = _lower_first(obj)
    return f"detach & reset {obj}" if action == "detach" else obj


def _simplify_floor(phrase: str) -> str:
    for rx, to in _FLOOR_WORDS:
        phrase = rx.sub(to, phrase)
    return re.sub(r"\s+", " ", phrase).strip()


def _fold_into_flooring(by_trade: Dict[str, List[str]]) -> Optional[str]:
    """When a room gets a new floor, take what goes in with it out of the
    other trades and return the Flooring line: the floor alone, what goes in
    with it understood. None when there's no floor to fold into."""
    if "Flooring" not in by_trade:
        return None
    surfaces = [s for d in by_trade.get("Paint", []) for s in paint_surfaces(d)]
    trim_paint_only = bool(surfaces) and set(surfaces) <= _TRIM_SURFACES

    floor = [d for d in by_trade["Flooring"] if not _floor_part("Flooring", d, False)]
    if not floor:
        return None
    parts: List[str] = []
    # In the order the work goes: what is under the floor, its trim, then paint
    for trade in ("Insulation", "Flooring", "Trim", "Paint"):
        keep = []
        for d in by_trade.get(trade, []):
            if trade == "Flooring" and d in floor:
                continue
            if _floor_part(trade, d, trim_paint_only):
                phrase = _floor_part_phrase(trade, d)
                if phrase and phrase.lower() not in {p.lower() for p in parts}:
                    parts.append(phrase)
            elif trade != "Flooring":
                keep.append(d)
        if trade != "Flooring":
            if keep:
                by_trade[trade] = keep
            else:
                by_trade.pop(trade, None)

    main: List[str] = []
    for phrase in _trade_phrases("Flooring", floor):
        phrase = _simplify_floor(phrase)
        if phrase.lower() not in {m.lower() for m in main}:
            main.append(phrase)
    # What goes in with it is understood, not listed (owner, 2026-11-25)
    return ", ".join(main)


def _drop_painted_trim(by_trade: Dict[str, List[str]]) -> None:
    """A baseboard (or other trim) the Paint line lists is not listed again
    under Trim: "Paint: walls, ceiling, baseboard" says it (owner, 2026-11-25)"""
    painted = {s for d in by_trade.get("Paint", []) for s in paint_surfaces(d)}
    if not painted or "Trim" not in by_trade:
        return
    keep = []
    for d in by_trade["Trim"]:
        surfaces = [name for name, rx in PAINT_SURFACES if rx.search(split_action(d)[1])]
        if not (surfaces and set(surfaces) <= painted):
            keep.append(d)
    if keep:
        by_trade["Trim"] = keep
    else:
        by_trade.pop("Trim")


def summarize_room(descriptions: Iterable[str]) -> List[Dict[str, Any]]:
    """[{trade, items: [phrase]}] for one room's line descriptions, trades in
    the order the work is done. A new floor takes what goes in with it into
    one line (_fold_into_flooring)."""
    by_trade: Dict[str, List[str]] = {}
    for d in descriptions:
        if is_rebuild_line(d):
            by_trade.setdefault(trade_of(d), []).append(d)
    flooring = _fold_into_flooring(by_trade)
    _drop_painted_trim(by_trade)
    rank = {name: i for i, name in enumerate(DISPLAY_ORDER)}
    result = []
    for trade in sorted(by_trade, key=lambda t: rank.get(t, len(rank))):
        items = [flooring] if trade == "Flooring" and flooring else _trade_phrases(trade, by_trade[trade])
        if items:
            result.append({"trade": trade, "items": items})
    return result


def _descriptions(container: Dict[str, Any]) -> List[str]:
    return [(li.get("description") or "").strip() for li in container.get("line_items") or []]


def _count_skipped(descriptions: Iterable[str]) -> int:
    return sum(1 for d in descriptions if d and not is_rebuild_line(d))


_SUBROOM = re.compile(r"^subroom:\s*(.+?)(?:\s*\(\d+\))?$", re.IGNORECASE)


# How estimates write the same room: "Mstr Closet", "MBR Closet", "Bedroom1",
# "Primary Closet" beside "Master Bedroom"
_ROOM_WORDS = {
    "mstr": "master", "primary": "master", "mbr": "master bedroom", "br": "bedroom", "bed": "bedroom",
    "bdrm": "bedroom", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6",
}
_BEDROOM = re.compile(r"\bbedroom\b|\bguest room\b|\bnursery\b|\bsuite\b|^master$|"
                      r"\b(?:sons?|daughters?|kids?|childs|childrens|boys?|girls?) room\b")
_CLOSET = re.compile(r"\b(?:walk ?in )?closet\b(?: (\d+)$)?")
# One room named for both ("Office & closet"), not a closet of another
_JOINT_NAME = re.compile(r"[&/+,]|\band\b", re.IGNORECASE)


def _room_key(name: str) -> str:
    """A room's name with its spelling evened out: "Mstr Bed Room" and
    "Primary Bedroom" -> 'master bedroom'"""
    text = re.sub(r"['\u2019]", "", name.lower())
    words = re.findall(r"[a-z]+|\d+", text)
    return " ".join(_ROOM_WORDS.get(w, w) for w in words).replace("bedroom room", "bedroom")


def _closet_bedrooms(name: str) -> List[str]:
    """The bedrooms (as _room_key) a closet could be named for: "Bedroom 2
    Closet 1" -> bedroom 2, "Master Closet" -> master bedroom. None for a
    room that isn't a closet, or a closet that names no room."""
    key = _room_key(name)
    m = _CLOSET.search(key)
    if not m or _JOINT_NAME.search(name):
        return []
    base = " ".join((key[:m.start()] + key[m.end():]).split())
    if not base:
        return []
    # "Bedroom Closet 2" is Bedroom's second closet or Bedroom 2's
    bases = [base] + ([f"{base} {m.group(1)}"] if m.group(1) else [])
    return bases + [f"{b} bedroom" for b in bases if not _BEDROOM.search(b) or b == "master"]


def join_closets(areas: List[Tuple[Optional[str], str, List[Dict[str, Any]]]]
                 ) -> List[Tuple[Optional[str], str, List[Dict[str, Any]]]]:
    """Each closet's lines with its bedroom's, where the bedroom is and under
    its name (owner, 2026-11-30). The bedroom is the one on its level the
    closet is named for; where none has work the scope lists, or it could be
    either of two, the closet stays a room of its own. The scope of work and
    the invoice (estimate_invoice.py) both read rooms this way."""
    bedrooms = [
        (i, level, _room_key(name)) for i, (level, name, items) in enumerate(areas)
        if _BEDROOM.search(_room_key(name)) and "closet" not in _room_key(name)
        and any(is_rebuild_line(li.get("description") or "") for li in items)
    ]
    into: Dict[int, int] = {}
    for i, (level, name, _items) in enumerate(areas):
        keys = _closet_bedrooms(name)
        found = [at for at, its_level, key in bedrooms if its_level == level and key in keys]
        if len(found) == 1:
            into[i] = found[0]
    joined = {i: list(items) for i, (_, _, items) in enumerate(areas)}
    for closet, bedroom in into.items():
        joined[bedroom].extend(joined[closet])
    return [(level, name, joined[i]) for i, (level, name, _) in enumerate(areas) if i not in into]


def _merge_same_scope(areas: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Rooms on a level with the same scope read once, under all their names:
    "Family Room, Hallway/Living Room" (owner, 2026-11-25)"""
    out: List[Dict[str, Any]] = []
    for area in areas:
        same = next((a for a in out if a.get("level") == area.get("level") and a["trades"] == area["trades"]), None)
        if same:
            same["name"] = f"{same['name']}, {area['name']}"
        else:
            out.append(dict(area))
    return out


def summarize_estimate(parsed: Dict[str, Any]) -> Dict[str, Any]:
    """The rough scope of a parsed estimate (parse_estimate's result).

    Returns {areas: [{level, name, trades: [{trade, items}]}], text,
    line_count, skipped_count}: line_count is how many lines were read,
    skipped_count how many were left out as mitigation or labor minimums."""
    areas: List[Dict[str, Any]] = []
    line_count = 0
    skipped = 0

    def add(level: Optional[str], name: str, descriptions: List[str]) -> None:
        nonlocal line_count, skipped
        line_count += len([d for d in descriptions if d])
        skipped += _count_skipped(descriptions)
        trades = summarize_room(descriptions)
        if trades:
            areas.append({"level": level, "name": name, "trades": trades})

    found: List[Tuple[Optional[str], str, List[Dict[str, Any]]]] = []
    for sec in parsed.get("standalone_sections") or []:
        if not _SKIP_SECTIONS.match((sec.get("name") or "").strip()):
            found.append((None, sec.get("name") or GENERAL, list(sec.get("line_items") or [])))
        else:
            skipped += len(_descriptions(sec))
            line_count += len(_descriptions(sec))
    for lv in parsed.get("levels") or []:
        rooms: List[Tuple[Optional[str], str, List[Dict[str, Any]]]] = []
        for rm in lv.get("rooms") or []:
            name = (rm.get("name") or "Room").strip()
            m = _SUBROOM.match(name)
            if m and rooms:
                # A subroom (a bay, a closet) is part of the room before it
                rooms[-1][2].extend(rm.get("line_items") or [])
                continue
            rooms.append((lv.get("name"), m.group(1) if m else name, list(rm.get("line_items") or [])))
        found.extend(rooms)
    for sec in parsed.get("appendix_sections") or []:
        descs = _descriptions(sec)
        if _SKIP_SECTIONS.match((sec.get("name") or "").strip()):
            skipped += len([d for d in descs if d])
            line_count += len([d for d in descs if d])
        else:
            found.append((None, sec.get("name") or GENERAL, list(sec.get("line_items") or [])))
    for level, name, items in join_closets(found):
        add(level, name, _descriptions({"line_items": items}))

    areas = _merge_same_scope(areas)
    return {
        "areas": areas,
        "text": format_scope(areas),
        "line_count": line_count,
        "skipped_count": skipped,
    }


def paint_phrase(surfaces: List[str]) -> str:
    """'Paint walls & ceiling' (owner, 2026-11-25): the baseboard and trim
    painted with the walls go unsaid; painted alone, they're named"""
    shown = [s for s in surfaces if s not in _TRIM_SURFACES] or list(surfaces)
    return f"Paint {_and_list(shown)}" if shown else "Paint"


# Trades a room's line names and no more (owner, 2026-11-25)
BY_NAME_ONLY = {"Electrical": "Electrical"}


def _area_line(trades: List[Dict[str, Any]]) -> str:
    """A room's work in one line (owner, 2026-11-25): "Replace insulation,
    Replace drywall, Paint walls & ceiling, Replace carpet" """
    parts: List[str] = []
    for t in trades:
        if t["trade"] == "Paint":
            parts.append(paint_phrase(t["items"]))
        elif t["trade"] in BY_NAME_ONLY:
            # Whatever was replaced or reset, the trade's name says it
            parts.append(BY_NAME_ONLY[t["trade"]])
        else:
            parts.extend(t["items"])
    return ", ".join(parts)


def format_scope(areas: List[Dict[str, Any]]) -> str:
    """The scope as plain text: a level heading when the estimate has more
    than one level, then each area's name and its work in one line"""
    levels = {a["level"] for a in areas if a.get("level")}
    show_levels = len(levels) > 1
    blocks: List[str] = []
    current_level = None
    for area in areas:
        lines: List[str] = []
        level = area.get("level")
        if show_levels and level and level != current_level:
            lines.append(f"[{level}]")
            current_level = level
        lines.append(area["name"])
        lines.append(_area_line(area["trades"]))
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)
