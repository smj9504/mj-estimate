"""
CoreLogic Symbility estimates (Erie, Liberty Mutual, Safeco, SageSure...),
read into the rooms and lines xactimate_reference_parser.parse_estimate
gives, so whatever reads an Xactimate estimate's result reads these too.

    Description Quantity Unit Price Per RC Depreciation ACV
    ESTIMATE: Structure (Carrier - 001) Claim #..., ...
    FLOORPLAN: Main Level
    Living Room
    Length: 10' Width: 10' Height: 8' Flat
    1 Quarter Round, Stain Grade - Replace 40.00 (42.40) $5.00 LF $212.00 $2.00 $210.00
    Includes 6% waste on material quantity.
    Living Room - Subtotal (1 item) $212.00 $2.00 $210.00
    Main Level - Subtotal (40 items) ...

A room is the lines above its Subtotal, which names it; a Subtotal with no
lines of its own is its plan's. The columns after the unit depend on the
carrier: [O&P, taxes], then RC, depreciation and ACV or only a total cost.

Lines are given in the wording the Xactimate readers sort into trades
(normalize_description): "Drywall/Plaster Wall - Paint, 2 Coats" would
otherwise read as drywall work.
"""

import re
from typing import Any, Dict, List, Optional

_HEADER = re.compile(r"^Description\s+(?:(Coverage)\s+)?Quantity\s+Unit Price\s+Per\b(.*)$", re.IGNORECASE)
_PLAN = re.compile(r"^(?:FLOORPLAN|ROOFPLAN|EXTERIOR PLAN):\s*(.+?)\s*(?:\(con'?t\))?$")
# One PDF can hold several: "ESTIMATE: Structure (Carrier - 001) Claim #..."
_ESTIMATE = re.compile(r"^ESTIMATE:\s*(.+?)\s+Claim #")
_MITIGATION = re.compile(r"mitigation|emergency services", re.IGNORECASE)
_SUBTOTAL = re.compile(r"^(.+?)\s*-\s*Subtotal \(\d+ ite")
# A credit prints as "$(50.00)"
_MONEY = r"-?\(?\$\s?[-(]?[\d,]+\.\d{2}\)?"
# "1 Quarter Round - Replace 40.00 (42.40) $5.00 LF [20/25 Average] $212.00 ..."
# The amounts can print with a space ("$ 0.00", "E A") or none between them,
# and a long quantity cut short ("1,000.00 (1,100....")
_ITEM = re.compile(
    r"^(?P<num>\d{1,4})\s+(?P<desc>\S.*?)\s+(?P<qty>-?[\d,]*\.?\d+)(?:\s+\([\d,.]+\)?)?\s+"
    rf"(?P<price>{_MONEY})\s+(?P<unit>[A-Z]\s?[A-Z])\b(?P<age>[^$]*?)\s*"
    rf"(?P<amounts>(?:{_MONEY}\s*)+)$"
)
_COVERAGE = re.compile(
    r"\s+(?:Dwelling|Other Structures?|Building|Contents|Personal Property|Code(?: Upgrade)?|Ordinance or Law)$",
    re.IGNORECASE)

_ACTIONS = (r"Replace|Remove|Tear Out|Tear Off|Rem/Reset|Remove/Reset|Detach/Reset|Rem/Replace|Remove/Replace|"
            r"Install|Supply|Prime|Seal|Paint|Stain|Clean")
# The end of a description that wrapped: "Replace", "Up to 9' High - Replace"
_WRAPPED_ACTION = re.compile(rf"^(?:-\s|.{{1,60}}\s-\s)?(?:{_ACTIONS})\b(?:\s*[&,]\s*[\w\s&,]+)?$")
_UNFINISHED = re.compile(r"(?:\s-|\s-\s(?:Tear|Rem)|,|&|/)$")
_NOT_DESCRIPTION = re.compile(
    r"^(?:Includes \d|Claim \S+ Page|Conversion:|Materials quantity|Length:|Walls:|Doors:|Floor:|Code Upgrade)",
    re.IGNORECASE)


def _num(text: str) -> float:
    """'$1,032.67' -> 1032.67; '($5.00)' and '-$5.00' -> -5.0"""
    digits = re.sub(r"[^\d.]", "", text)
    value = float(digits) if digits else 0.0
    return -value if "-" in text or "(" in text else value


def is_symbility(page_texts: List[str]) -> bool:
    return any(_HEADER.match(line.strip()) for text in page_texts for line in (text or "").split("\n"))


_DRYWALL_FACE = re.compile(r"\bDrywall/Plaster (Wall|Ceiling)s?\b", re.IGNORECASE)
# "Base Molding, Paint Grade", or cut at the wrap: "Base Molding, Paint"
_GRADE = re.compile(r",?\s*\b(?:Paint|Stain)[- ]Grade\b|,\s*(?:Paint|Stain)$", re.IGNORECASE)
# How good the item is, at the end of its name: "Ceiling Fixture Good"
_QUALITY = re.compile(r",?\s+(?:Very Good|Good|Average|Economy|Standard|Premium|Deluxe)$", re.IGNORECASE)
_ITEL = re.compile(r"^ITEL,\s*(.+?),\s*(Tear Out|Remove|Replace|Install|Supply)\b.*$", re.IGNORECASE)
_FINISH = r"(?:Spot )?(?:Prime|Seal|Paint|Stain|Varnish|Finish)\b"
_FINISH_FIRST = re.compile(rf"^({_FINISH}[^-]*?)\s+-\s+(?!(?:{_ACTIONS})$)(.+)$", re.IGNORECASE)
_FINISH_LAST = re.compile(rf"^(.+)\s+-\s+({_FINISH}.*)$", re.IGNORECASE)
_RESET = r"Rem(?:ove)?/Reset|Detach/Reset|Detach|Reset"
_PREFIX_ACTION = re.compile(
    rf"^(Tear Out|Tear Off|{_RESET}|Rem(?:ove)?/Replace)\s*-\s*(.+)$", re.IGNORECASE)
_SUFFIX_ACTION = re.compile(
    rf"^(.+?)\s*-\s*(Tear Out|Tear Off|{_RESET}|Rem(?:ove)?/Replace|Remove|Replace|Install)$", re.IGNORECASE)
# What goes in with another line, or is a price on top of it
_ADD_ON = re.compile(
    r"^(?:Add-?on\b|Adjustment,|Acclimation|[\w ]+(?:er|ian)'s Work\b)|,\s*Caulking\b|"
    r"\b(?:Height Allowance|Step Charge|Steep Roof Charge|Additional Layer)\b", re.IGNORECASE)
# Lines read by how they start: (pattern, what goes in front)
_READ_AS = [(re.compile(rx, re.IGNORECASE), front) for rx, front in [
    (r"(?:Trucking & Hauling|Dump (?:Trailer|Truck))\b", "Haul debris - "),
    (r"Tape & Drape\b", "Mask - "),
    (r"Wipe\b", "Clean - "),
    (r"Equipment Set-?up\b|Emergency Service Call\b", "Equipment setup - "),
]]
_SAME_THING = [(re.compile(rx, re.IGNORECASE), to) for rx, to in [
    (r"\bCeiling/Paddle Fan\b", "Ceiling fan"),
    (r"\bGrill, Air Return\b", "Air return grille"),
    (r"\bBase Molding\b", "Baseboard"),
]]


def _action(word: str) -> str:
    word = word.lower()
    if "reset" in word or word == "detach":
        return "Detach & Reset"
    if "/replace" in word:
        return "R&R"
    if word == "supply":
        return "Install"
    return "Remove" if word.startswith(("tear", "rem")) else word.capitalize()


def normalize_description(description: str) -> str:
    """_as_xactimate, without the capital on every word: "Drip Edge" ->
    "Drip edge"."""
    text = _as_xactimate(description)
    return re.sub(r"(?<=[\s/(&])[A-Z](?=[a-z])", lambda m: m.group(0).lower(), text)


def _as_xactimate(description: str) -> str:
    """A line in the words Xactimate uses for the same work:
    'Drywall/Plaster Wall - Paint, 2 Coats' -> 'Paint, 2 Coats the walls',
    'Register, 10"x4" - Rem/Reset' -> 'Detach & Reset Register, 10"x4"'"""
    desc = re.sub(r"\s+", " ", description or "").strip(" -")
    if _ADD_ON.search(desc):
        return f"Add on {desc}"
    for rx, front in _READ_AS:
        if rx.match(desc):
            return f"{front}{desc}"
    if re.match(r"(?:Screen,?\s+)?Sand\b.*\bFinish\b.*\bFloor", desc, re.IGNORECASE):
        return "Refinish wood floor"
    for rx, to in _SAME_THING:
        desc = rx.sub(to, desc)

    # Before the finishes: the grade of a board is not paint work
    desc = re.sub(r"\s+", " ", _GRADE.sub("", desc)).strip()
    for rx, finish, surface in ((_FINISH_FIRST, 1, 2), (_FINISH_LAST, 2, 1)):
        m = rx.match(desc)
        if m:
            on = _DRYWALL_FACE.sub(lambda f: "walls" if f.group(1).lower() == "wall" else "ceiling", m.group(surface))
            # The surface is painted, not the drywall replaced
            on = re.sub(r"\bDrywall(?:/Plaster)?\s*", "", on, flags=re.IGNORECASE).strip()
            how = re.sub(r"^(?:Finish|Varnish)\b", "Stain & finish", m.group(finish), flags=re.IGNORECASE)
            return f"{how} the {on}"

    m = _PREFIX_ACTION.match(desc)
    if m:
        action, item = _action(m.group(1)), m.group(2)
    else:
        m = _SUFFIX_ACTION.match(desc) or _ITEL.match(desc)
        if not m:
            return _QUALITY.sub("", re.sub(r"^ITEL,\s*", "", desc))
        action, item = _action(m.group(2)), m.group(1)
        # "ITEL, Wood, Supply": a price for a wood floor
        if item.lower() == "wood":
            item = "Wood floor"
    return f"{action} {_QUALITY.sub('', item)}"


def _parse_item(line: str, coverage: bool, total_only: bool) -> Optional[Dict[str, Any]]:
    m = _ITEM.match(line)
    if not m:
        return None
    amounts = [_num(a) for a in re.findall(_MONEY, m.group("amounts"))]
    # [O&P, taxes] RC, depreciation, ACV - or [O&P, taxes] total cost
    tail = 1 if total_only else 3
    if len(amounts) < tail:
        return None
    before, last = amounts[:-tail], amounts[-tail:]
    # "R eplace - Felt": the first letter of a code upgrade line stands apart
    desc = re.sub(r"^([B-Z]) (?=[a-z]{2})", r"\1", m.group("desc").strip())
    if coverage:
        desc = _COVERAGE.sub("", desc)
    return {
        "item_number": int(m.group("num")),
        "description": desc,
        "quantity": _num(m.group("qty")),
        "unit": m.group("unit").replace(" ", ""),
        "unit_price": _num(m.group("price")),
        "op": before[0] if len(before) == 2 else None,
        "tax": before[1] if len(before) == 2 else None,
        "rcv": last[0],
        "depreciation": None if total_only else -abs(last[1]),
        "acv": last[0] if total_only else last[2],
        "note": None,
    }


def read_symbility(parsed: Dict[str, Any]) -> Dict[str, Any]:
    """parse_estimate's result read as Symbility when that's what its pages
    are, else as it is. Goes by the column header, not by whether any lines
    were found: the Xactimate reader finds a stray few in some of these."""
    pages = parsed.get("_page_texts") or []
    if not is_symbility(pages):
        return parsed
    result = parse_symbility(pages)
    return result if result["levels"] or result["appendix_sections"] else parsed


def parse_symbility(page_texts: List[str]) -> Dict[str, Any]:
    """The estimate's plans (levels), rooms and lines, as parse_estimate
    gives them. Each room's Subtotal, its RC, is in its totals."""
    levels: List[Dict[str, Any]] = []
    # Water mitigation is billed on its own job: kept apart from the rooms
    mitigation: List[Dict[str, Any]] = []
    in_mitigation = False
    level: Optional[Dict[str, Any]] = None
    pending: List[Dict[str, Any]] = []
    coverage = total_only = False
    wraps = 0

    def close_room(name: str, rcv: Optional[float]) -> None:
        nonlocal level, pending
        if in_mitigation:
            mitigation.extend(pending)
            pending = []
            return
        if level is None:
            level = {"name": "Main Level", "rooms": [], "level_totals": None}
            levels.append(level)
        level["rooms"].append({
            "name": name, "line_items": pending, "totals": None if rcv is None else {"rcv": rcv},
        })
        pending = []

    for text in page_texts:
        in_table = False
        for raw in (text or "").split("\n"):
            line = raw.strip()
            header = _HEADER.match(line)
            if header:
                in_table = True
                coverage = bool(header.group(1))
                total_only = not re.search(r"\bACV\b", header.group(2))
                wraps = 0
                continue
            # Only under a column header: not the plans, recaps and payment pages
            if not in_table or not line:
                continue

            estimate = _ESTIMATE.match(line)
            if estimate:
                if bool(_MITIGATION.search(estimate.group(1))) != in_mitigation:
                    if pending:
                        close_room("General Items", None)
                    in_mitigation = not in_mitigation
                    level = None
                continue

            plan = _PLAN.match(line)
            if plan:
                name = plan.group(1)
                if not in_mitigation and (level is None or level["name"] != name):
                    level = next((lv for lv in levels if lv["name"] == name), None)
                    if level is None:
                        level = {"name": name, "rooms": [], "level_totals": None}
                        levels.append(level)
                wraps = 0
                continue

            subtotal = _SUBTOTAL.match(line)
            if subtotal:
                amounts = [_num(a) for a in re.findall(_MONEY, line)]
                tail = 1 if total_only else 3
                rcv = amounts[-tail] if len(amounts) >= tail else None
                # With no lines since the last one it's the plan's, or a repeat
                if pending:
                    close_room(subtotal.group(1).strip(), rcv)
                wraps = 0
                continue

            item = _parse_item(line, coverage, total_only)
            if item:
                pending.append(item)
                wraps = 2
                continue

            # The rest of a description that wrapped: "... Up to 6\" -" / "Replace"
            if wraps and pending and not _NOT_DESCRIPTION.match(line) and (
                _UNFINISHED.search(pending[-1]["description"]) or _WRAPPED_ACTION.match(line)
            ):
                pending[-1]["description"] += f" {line}"
                wraps -= 1
            else:
                wraps = 0

    if pending:
        close_room("General Items", None)
    for items in [rm["line_items"] for lv in levels for rm in lv["rooms"]] + [mitigation]:
        for li in items:
            li["description"] = normalize_description(li["description"])
    return {
        "standalone_sections": [],
        "levels": [lv for lv in levels if lv["rooms"]],
        "appendix_sections": [{"name": "Water Mitigation", "line_items": mitigation}] if mitigation else [],
        "_page_texts": list(page_texts),
    }
