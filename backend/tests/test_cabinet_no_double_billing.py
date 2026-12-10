"""What a carrier review of a kitchen estimate caught billed twice, priced once:
a slide-in range's opening counted as a base cabinet; the dishwasher in the
appliance D&R, the plumbing disconnect and the electrical line at once; the
under-sink parts' hookup on top of the reconnect that makes it; a cleanup line
claiming the debris the dumpster hauls; light rail over the refrigerator."""

from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.cabinet_estimate.calculator import BoxInput, calculate_estimate  # noqa: E402
from app.domains.cabinet_estimate.pricing import SCOPE_ITEMS  # noqa: E402
from app.domains.unit_prices.tables import use_prices  # noqa: E402


def _box(code, cab_type, width, height, specialty=None, **kw):
    return BoxInput(
        code=code, cab_type=cab_type, location="perimeter", width_inches=width,
        height_inches=height, is_specialty=bool(specialty), specialty_type=specialty,
        has_glass_door=False, qty=1, **kw,
    )


# The kitchen the review read: B36, B36, the slide-in range, DB15, B18 below;
# W3618 over the refrigerator, two W4236, W1536, W1836 over the counter.
BASES = [
    _box("B36", "base", 36, 34.5), _box("B36", "base", 36, 34.5),
    _box("RB36S", "base", 36, 34.5, "range_base_slide_in", range_panel_count=2),
    _box("DB15", "base", 15, 34.5, "drawer_base"), _box("B18", "base", 18, 34.5),
]
UPPERS = [
    _box("W3618", "wall", 36, 18), _box("W4236", "wall", 42, 36), _box("W4236", "wall", 42, 36),
    _box("W1536", "wall", 15, 36), _box("W1836", "wall", 18, 36),
]
APPLIANCES = [
    {"type": "dishwasher", "qty": 1}, {"type": "refrigerator", "qty": 1},
    {"type": "range_gas_slide", "qty": 1}, {"type": "garbage_disposal", "qty": 1},
]


def _estimate(boxes=None, **kw):
    # No O&P, which the lines carry in their prices: the rates as they are.
    return calculate_estimate(
        boxes or BASES + UPPERS, "Semi-Custom", "22030", overhead_pct=0, profit_pct=0, **kw,
    )


def _line(result, start):
    [li] = [li for li in result.line_items if li.description.startswith(start)]
    return li


def _lines(result, part):
    return [li for li in result.line_items if part in li.description]


# ── The slide-in range's opening ──

def test_a_slide_in_ranges_opening_is_no_base_cabinet():
    r = _estimate(include_quarter_round=True, include_countertop_reset=True)
    # 3 + 3 + 1.25 + 1.5: the range stands in the gap, nothing under it.
    assert _line(r, "Base Cabinets").quantity == 8.75
    assert _line(r, "Base Cabinet Installation").quantity == 8.75
    assert _line(r, "Toe Kick").quantity == 8.75
    assert _line(r, "Quarter Round").quantity == 8.75
    assert _line(r, "Countertop Detach & Reset").notes.startswith("8.75 LF")  # under its minimum
    assert _line(r, "Cabinet Demolition").quantity == 8.75 + 12.75
    assert r.base_lf == 8.75
    # Its finished end panels are still billed.
    assert _line(r, "Range End Panel").quantity == 2


def test_a_drop_in_ranges_cut_cabinet_still_is_one():
    r = _estimate([_box("B36", "base", 36, 34.5), _box("RB36D", "base", 36, 34.5, "range_base_drop_in")])
    assert r.base_lf == 6


# ── The dishwasher, once ──

def test_a_dishwasher_in_the_appliance_dr_is_not_disconnected_or_rewired_again():
    r = _estimate(
        include_plumbing=True, include_electrical=True, include_dw_hookup=True,
        include_appliance_rr=True, appliance_list=APPLIANCES,
    )
    disconnect = _line(r, "Plumbing Disconnect")
    assert disconnect.description == "Plumbing Disconnect (sink, disposal)"
    assert disconnect.total == SCOPE_ITEMS["plumbing_disconnect"] - SCOPE_ITEMS["plumbing_disconnect_dw"]
    assert "Detach & Reset" in disconnect.notes

    electrical = _line(r, "Electrical Disconnect")
    assert electrical.description == "Electrical Disconnect & Reconnect (under-cabinet lighting)"
    assert electrical.total == (
        SCOPE_ITEMS["electrical_disconnect_reconnect"] - 2 * SCOPE_ITEMS["electrical_appliance_reconnect"]
    )
    assert electrical.notes == "Licensed electrician; the DW and range reconnected in their Detach & Reset"

    # The D&R line is the one place the dishwasher's hookup is billed.
    assert "Dishwasher" in _line(r, "Detach & Reset Appliances").description
    for li in _lines(r, "DW "):
        assert li.description.endswith("- part only")
        assert li.material_share == 1.0
    assert _line(r, "DW Supply Line").unit_price == pytest.approx(round(SCOPE_ITEMS["dw_supply_line"] * 0.42, 2))
    assert _line(r, "DW Angle Stop").unit_price == pytest.approx(round(SCOPE_ITEMS["dw_angle_stop"] * 0.38, 2))


def test_without_the_dishwasher_in_the_dr_the_trades_still_hook_it_up():
    r = _estimate(
        include_plumbing=True, include_electrical=True, include_dw_hookup=True,
        include_appliance_rr=True, appliance_list=[{"type": "refrigerator", "qty": 1}],
    )
    disconnect = _line(r, "Plumbing Disconnect")
    assert disconnect.description == "Plumbing Disconnect (sink, disposal, DW supply/drain)"
    assert disconnect.total == SCOPE_ITEMS["plumbing_disconnect"]
    electrical = _line(r, "Electrical Disconnect")
    assert electrical.description == "Electrical Disconnect & Reconnect (DW, under-cabinet lighting, range)"
    assert electrical.total == SCOPE_ITEMS["electrical_disconnect_reconnect"]
    assert electrical.notes == "Licensed electrician"
    # The plumber hooks the dishwasher up: its parts at part + labor.
    assert _line(r, "DW Supply Line").description == "DW Supply Line - Braided"
    assert _line(r, "DW Supply Line").unit_price == SCOPE_ITEMS["dw_supply_line"]
    # A dishwasher listed with no D&R ticked is not carried by one either.
    off = _estimate(include_plumbing=True, include_electrical=True, appliance_list=APPLIANCES)
    assert _line(off, "Plumbing Disconnect").total == SCOPE_ITEMS["plumbing_disconnect"]


def test_only_the_range_in_the_dr_comes_off_the_electrical_line():
    r = _estimate(
        include_electrical=True, include_appliance_rr=True,
        appliance_list=[{"type": "range_electric", "qty": 1}, {"type": "dishwasher", "qty": 0}],
    )
    electrical = _line(r, "Electrical Disconnect")
    assert electrical.description == "Electrical Disconnect & Reconnect (DW, under-cabinet lighting)"
    assert electrical.total == (
        SCOPE_ITEMS["electrical_disconnect_reconnect"] - SCOPE_ITEMS["electrical_appliance_reconnect"]
    )
    assert electrical.notes == "Licensed electrician; the range reconnected in its Detach & Reset"


# ── Under-sink parts ──

def test_the_sinks_parts_are_billed_as_parts_the_reconnect_hooks_up():
    r = _estimate(include_plumbing=True)
    for start, key, share, qty in (
        ("P-Trap Assembly", "p_trap_assembly", 0.56, 1),
        ("Supply Line - Braided", "supply_line_each", 0.42, 2),
        ("Angle Stop Valve", "angle_stop_each", 0.38, 2),
    ):
        li = _line(r, start)
        assert li.description.endswith("- part only")
        assert li.unit_price == pytest.approx(round(SCOPE_ITEMS[key] * share, 2))
        assert li.quantity == qty
        assert li.material_share == 1.0
        assert li.notes == "Part only; the Plumbing Reconnect hooks it up"
    assert "parts only" in _line(r, "Plumbing Reconnect").notes


def test_a_price_books_part_price_is_the_one_billed():
    with use_prices({"SCOPE_ITEMS.p_trap_assembly": [12.0, 50.0]}):
        r = _estimate(include_plumbing=True)
    assert _line(r, "P-Trap Assembly").unit_price == 12.0


# ── Cleanup and the dumpster ──

def test_with_a_dumpster_the_cleanup_line_is_the_cleaning_alone():
    with_dumpster = _estimate(include_dumpster=True)
    cleanup = _line(with_dumpster, "Final Cleanup")
    assert cleanup.description == "Final Cleanup"
    assert "haul-off is the dumpster" in cleanup.notes
    assert _lines(with_dumpster, "Dumpster")

    without = _estimate(include_dumpster=False)
    assert _line(without, "Final Cleanup").description == "Final Cleanup & Debris Removal"
    assert _line(without, "Final Cleanup").total == cleanup.total


# ── Light rail ──

def test_light_rail_runs_under_the_uppers_over_the_counter():
    r = _estimate(include_light_rail=True)
    rail = _line(r, "Light Rail Molding")
    # 3.5 + 3.5 + 1.25 + 1.5: not under W3618, over the refrigerator.
    assert rail.quantity == 9.75
    assert rail.notes == (
        "Conceals under-cabinet lighting; none under W3618, which hangs over an appliance or window"
    )


def test_a_typed_light_rail_length_is_billed_as_typed():
    assert _line(_estimate(include_light_rail=True, light_rail_lf=12.75), "Light Rail").quantity == 12.75


def test_a_fridge_deep_upper_or_a_microwave_cabinet_takes_no_light_rail():
    r = _estimate(BASES + [
        _box("W3630", "wall", 36, 30),
        _box("W362424", "wall", 36, 24, "refrigerator_wall_deep"),
        _box("W3030M", "wall", 30, 30, "otr_microwave_wall"),
    ], include_light_rail=True)
    assert _line(r, "Light Rail").quantity == 3


def test_with_no_upper_over_the_counter_no_light_rail_is_billed_and_it_says_why():
    r = _estimate(BASES + [_box("W3618", "wall", 36, 18)], include_light_rail=True)
    assert not _lines(r, "Light Rail")
    assert any(w.startswith("Light rail: every wall cabinet hangs over") for w in r.warning_flags)
