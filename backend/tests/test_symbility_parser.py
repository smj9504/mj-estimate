"""CoreLogic Symbility estimates (insurance_extraction/parsers/
symbility_parser.py): read into rooms and lines like an Xactimate estimate,
each room's lines adding up to its Subtotal. The names, claim numbers and
prices here are made up."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.insurance_extraction.parsers.symbility_parser import (  # noqa: E402
    is_symbility, normalize_description, parse_symbility, read_symbility,
)
from app.domains.insurance_extraction.parsers.xactimate_reference_parser import (  # noqa: E402
    count_line_items, parse_estimate_pages,
)
from app.domains.rebuild.estimate_invoice import billed_areas  # noqa: E402
from app.domains.rebuild.scope_summary import is_rebuild_line, summarize_estimate, trade_of  # noqa: E402

RC = "Description Quantity Unit Price Per RC Depreciation ACV"
OP = "Description Quantity Unit Price Per Total O&P Total Taxes RC Depreciation ACV"
ESTIMATE = "ESTIMATE: Structure (Carrier - 099) Claim #CLM-1, Pat Homeowner"


def page(*lines, header=RC, estimate=ESTIMATE):
    return "\n".join(["Some Insurance", header, estimate, "Approved", *lines, "Claim CLM-1 Page 1 of 2 01/01/2026"])


def rooms(*pages):
    """{(plan, room): [(description, rcv)]}"""
    return {
        (lv["name"], rm["name"]): [(li["description"], li["rcv"]) for li in rm["line_items"]]
        for lv in parse_symbility(list(pages))["levels"] for rm in lv["rooms"]
    }


def test_a_room_is_the_lines_above_its_subtotal_across_pages():
    first = page(
        "FLOORPLAN: Main Level",
        "Living Room",
        "Length: 10' Width: 10' Height: 8' Flat",
        "Floor: 100.00 SF Ceiling: 100.00 SF Perim (F): 40.00 LF Perim (C): 40.00 LF",
        "FLOORING",
        "1 Wood Floor, Oak, 2-1/4\", #1 Common - Replace 100.00 (110.00) $10.00 SF $1,000.00 $100.00 $900.00",
        "Includes 10% waste on material quantity.",
    )
    second = page(
        "Living Room(con't)",
        "2 Register, 10\"x4\" - Rem/Reset 2 $30.00 EA $60.00 $0.00 $60.00",
        "Living Room - Subtotal (2 items) $1,060.00 $100.00 $960.00",
        "Kitchen",
        "3 Drywall/Plaster Ceiling - Prime 50.00 $1.00 SF $50.00 $5.00 $45.00",
        "Kitchen - Subtotal (1 item) $50.00 $5.00 $45.00",
        # The plan's own, with no lines of its own
        "Main Level - Subtotal (3 items) $1,110.00 $105.00 $1,005.00",
    )
    assert rooms(first, second) == {
        ("Main Level", "Living Room"): [
            ("Replace wood floor, oak, 2-1/4\", #1 common", 1000.00), ("Detach & reset register, 10\"x4\"", 60.00)],
        ("Main Level", "Kitchen"): [("Prime the ceiling", 50.00)],
    }


def test_every_set_of_columns():
    def only(header, line):
        result = parse_symbility([page("FLOORPLAN: Floorplan", line, "Den - Subtotal (1 item) $1.00", header=header)])
        (li,) = result["levels"][0]["rooms"][0]["line_items"]
        return li["description"], li["quantity"], li["unit"], li["unit_price"], li["op"], li["tax"], li["rcv"], li["acv"]

    assert only(RC, "1 Carpet - Replace 10.00 (11.00) $4.00 SF $40.00 $5.00 $35.00") == (
        "Replace carpet", 10.0, "SF", 4.0, None, None, 40.0, 35.0)
    assert only(OP, "1 Replace - Carpet 1,010.00 $4.00 SF $8.00 $2.00 $4,050.00 $50.00 $4,000.00") == (
        "Replace - carpet", 1010.0, "SF", 4.0, 8.0, 2.0, 4050.0, 4000.0)
    assert only(
        "Description Quantity Unit Price Per Age/Life Condition Total O&P Total Taxes RC Depreciation ACV",
        "1 Replace - Carpet 10.00 $4.00 SF 20/25 Average $0.00 $2.00 $42.00 $5.00 $37.00",
    ) == ("Replace - carpet", 10.0, "SF", 4.0, 0.0, 2.0, 42.0, 37.0)
    assert only("Description Quantity Unit Price Per Total Cost", "1 Carpet - Remove 10.00 $1.00 SF $10.00") == (
        "Remove carpet", 10.0, "SF", 1.0, None, None, 10.0, 10.0)
    assert only("Description Coverage Quantity Unit Price Per RC Depreciation ACV",
                "1 Replace - Carpet Dwelling 10.00 $4.00 SF $40.00 $5.00 $35.00")[0] == "Replace - carpet"


def test_amounts_however_they_print():
    found = rooms(page(
        "ROOFPLAN: Roofplan",
        # Spaces inside the amounts and the unit, and apart from the first letter
        "1 R eplace - Felt, 15LB 20.00 $30.00 S Q $ 0.00 $ 10.00 $ 610.00 $ 0.00 $610.00",
        # Amounts run together
        "2 Replace - Ridge Vent 10.00 $9.00 LF $0.00 $0.00 $90.00$20.00 $70.00",
        # A credit
        "3 Replace - Felt, 15LB 5.00 $30.00 SQ $0.00 $(3.00) $(153.00) $0.00 $(153.00)",
        "4 The quantity of felt has been reduced by the amount of ice and water shield used.",
        "Roof - Subtotal (3 items) $0.00 $7.00 $547.00$20.00 $527.00",
        header=OP,
    ))
    assert found == {("Roofplan", "Roof"): [
        ("Replace - felt, 15LB", 610.00), ("Replace - ridge vent", 90.00), ("Replace - felt, 15LB", -153.00)]}


def test_a_description_that_wraps_keeps_its_action():
    found = rooms(page(
        "FLOORPLAN: Floorplan",
        "1 Base Molding, Paint Grade, Over 3\" - Up to 6\" - 20.00 (21.00) $6.00 LF $126.00 $3.00 $123.00",
        "Replace",
        "Includes 5% waste on material quantity.",
        # Cut short in the PDF itself, with the action under it
        "2 Vinyl Siding, Double 4\", Standard 1,000.00 (1,100.... $3.00 SF $3,300.00 $0.00 $3,300.00",
        "- Remove",
        "3 Wood Floor, Underlayment, Rosin Paper - Tear 100.00 $0.10 SF $10.00 $0.00 $10.00",
        "Out",
        # A note, not part of the line
        "4 Light Fixture - Rem/Reset 1 $50.00 EA $50.00 $0.00 $50.00",
        "Allowed to match the hallway",
        "Den - Subtotal (4 items) $3,486.00 $3.00 $3,483.00",
    ))
    assert [d for d, _ in found[("Floorplan", "Den")]] == [
        "Replace baseboard, over 3\" - up to 6\"",
        "Remove vinyl siding, double 4\"",
        "Remove wood floor, underlayment, rosin paper",
        "Detach & reset light fixture",
    ]


def test_mitigation_is_kept_apart_from_the_rooms():
    result = parse_symbility([
        page("FLOORPLAN: Floorplan", "1 Carpet - Replace 10.00 $4.00 SF $40.00 $5.00 $35.00",
             "Den - Subtotal (1 item) $40.00 $5.00 $35.00"),
        page("FLOORPLAN: Floorplan", "1 Tear Out & Bag, Carpet 10.00 $2.00 SF $20.00 $0.00 $20.00",
             "Den - Subtotal (1 item) $20.00 $0.00 $20.00",
             estimate="ESTIMATE: Mitigation Claim #CLM-1, Pat Homeowner"),
    ])
    # Billed on its own job: neither document has it
    assert billed_areas(result) == [{"name": "Den", "description": "Replace carpet", "amount": 40.00}]
    assert summarize_estimate(result)["text"] == "Den\nReplace carpet"
    assert [(s["name"], len(s["line_items"])) for s in result["appendix_sections"]] == [("Water Mitigation", 1)]


@pytest.mark.parametrize("line, trade", [
    # Painting drywall is paint, and a board's grade isn't
    ("Drywall/Plaster Wall - Paint, 2 Coats", "Paint"),
    ("Prime & Paint - Drywall/Plaster Ceiling", "Paint"),
    ("Paint, 1 Coat - Drywall Soffit, Interior", "Paint"),
    ("Quarter Round - Stain & Finish", "Paint"),
    ("Finish - Crown Molding, 6\" & Under", "Paint"),
    ("Base Molding, Paint Grade, Over 3\" - Replace", "Trim"),
    ("Rem/Reset - Base Molding, Paint", "Trim"),
    ("Drywall, 2' Flood Cut, 1/2\" - Replace", "Drywall"),
    ("Sand, Stain, & Finish, Wood Floor, Dustless", "Flooring"),
    ("ITEL, Wood, Supply", "Flooring"),
    ("Rem/Reset - Grill, Air Return", "HVAC"),
    ("Rem/Reset - Ceiling/Paddle Fan Good, w/o Wiring", "Electrical"),
])
def test_lines_are_sorted_into_the_right_trade(line, trade):
    desc = normalize_description(line)
    assert (trade_of(desc), is_rebuild_line(desc)) == (trade, True)


@pytest.mark.parametrize("line", [
    "Add-on, Glue, Drywall, Ceilings",
    "Adjustment, Drywall, Ceiling, Taped, Level 4 Finish",
    "Quarter Round, Caulking",
    "Prime & Paint - Height Allowance, Ceiling, Over 10 Feet",
    "Electrician's Work",
    "Trucking & Hauling, 1/2 Ton",
    "Dump Trailer, Tandem Axle",
    "Tape & Drape Wall",
    "Equipment Set-Up, Take-Down, & Monitor",
    "Content Manipulation, Large Room - Rem/Reset",
])
def test_what_every_job_has_and_what_goes_with_a_line_are_not_listed(line):
    assert not is_rebuild_line(normalize_description(line))


def test_read_symbility_goes_by_the_column_header():
    text = page("FLOORPLAN: Floorplan", "1 Carpet - Replace 10.00 $4.00 SF $40.00 $5.00 $35.00",
                "Den - Subtotal (1 item) $40.00 $5.00 $35.00")
    as_xactimate = parse_estimate_pages([text])
    assert count_line_items(as_xactimate) == 0
    assert count_line_items(read_symbility(as_xactimate)) == 1

    xactimate = parse_estimate_pages(["\n".join([
        "Main Level", "Kitchen Height: 8'", "DESCRIPTION QUANTITY UNIT PRICE TAX O&P RCV DEPREC. ACV",
        "1. R&R Carpet 40.00 SF 13.00 20.00 60.00 600.00 0.00 600.00",
    ])])
    assert not is_symbility(xactimate["_page_texts"])
    assert read_symbility(xactimate) is xactimate
