"""A countertop cut to walls that aren't square, a peninsula's open back, and a
blind corner sink base: priced, explained on the line, and carried from
saving the estimate through its calculation, purchase order and PDF."""

from pathlib import Path
import sys

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app.main  # noqa: E402,F401
from app.domains.unit_prices.models import PriceBook, UnitPriceOverride  # noqa: E402
from app.core.database_factory import SQLAlchemySession  # noqa: E402
from app.domains.cabinet_estimate.calculator import BoxInput, calculate_estimate  # noqa: E402
from app.domains.cabinet_estimate.export_service import CabinetExportService  # noqa: E402
from app.domains.cabinet_estimate.models import (  # noqa: E402
    CabinetBox,
    CabinetEstimate,
    CabinetEstimateHistory,
    CabinetEstimateLineItem,
)
from app.domains.cabinet_estimate.schemas import CabinetBoxCreate, CabinetEstimateCreate  # noqa: E402
from app.domains.cabinet_estimate.service import CabinetEstimateService  # noqa: E402
from app.domains.cabinet_estimate.sketch_models import CabinetSketch  # noqa: E402
from app.domains.client.models import Claim, Client  # noqa: E402
from app.domains.product_library.models import Product  # noqa: E402


def _box(code, width, specialty=None, location="perimeter", **kw):
    return BoxInput(
        code=code, cab_type="base", location=location, width_inches=width,
        height_inches=34.5, is_specialty=bool(specialty), specialty_type=specialty,
        has_glass_door=False, qty=1, **kw,
    )


def _estimate(boxes=None, **kw):
    return calculate_estimate(
        boxes or [_box("B36", 36)], "Stock", "22030",
        include_demo=False, include_delivery=False, **kw,
    )


def _line(result, start):
    [li] = [li for li in result.line_items if li.description.startswith(start)]
    return li


def test_a_top_with_angled_corners_takes_20_percent_more_slab_at_its_material_price():
    plain_r = _estimate(include_countertop=True, countertop_sqft=42, countertop_material="Quartz")
    plain = _line(plain_r, "Countertop - Quartz (supply")
    assert plain.quantity == 42
    assert not plain.notes
    assert not [li for li in plain_r.line_items if "Extra Slab" in li.description]

    shaped_r = _estimate(
        include_countertop=True, countertop_sqft=42, countertop_material="Quartz", countertop_angled_corners=3,
    )
    shaped = _line(shaped_r, "Countertop - Quartz (supply")
    # The measured top at the installed rate...
    assert shaped.quantity == 42
    assert shaped.unit_price == plain.unit_price
    assert shaped.notes == "Cut to the angled walls: 3 angled corners, templated on site"
    # ...and the extra slab its angled pieces take at the slab's price alone:
    # fabricating and setting it is in the measured SF.
    extra = _line(shaped_r, "Countertop - Quartz - Extra Slab for Angled Pieces (material only)")
    assert extra.quantity == pytest.approx(8.4)
    assert extra.unit_price == pytest.approx(round(plain.unit_price * plain.material_share, 2))
    assert extra.unit_price < plain.unit_price
    assert extra.material_share == 1.0
    assert extra.notes.startswith("20% extra slab for the angled pieces (42 SF measured + 8.4 SF); material only")


def test_an_angled_island_top_is_priced_on_its_own_corners():
    r = _estimate(
        [_box("B30", 30, location="island")], include_countertop=True,
        countertop_sqft=40, countertop_angled_corners=0,
        island_countertop_sqft=30, island_countertop_angled_corners=1,
    )
    assert _line(r, "Countertop - ").quantity == 40
    island = _line(r, "Island Countertop - Laminate (supply")
    assert island.quantity == 30
    assert island.notes.startswith("Cut to the island's angles: 1 angled corner, templated on site")
    extra = _line(r, "Island Countertop - Laminate - Extra Slab")
    assert extra.quantity == 6
    assert extra.location == "island"
    assert not [li for li in r.line_items if li.description.startswith("Countertop - Laminate - Extra")]


def test_angled_joints_with_no_angled_top_warn_that_the_slab_is_missed():
    missed = _estimate(include_countertop=True, countertop_sqft=40, angled_joint_count=2)
    assert any("no countertop has angled corners" in w for w in missed.warning_flags)
    set_ = _estimate(include_countertop=True, countertop_sqft=40, angled_joint_count=2, countertop_angled_corners=2)
    assert not any("no countertop has angled corners" in w for w in set_.warning_flags)


def test_a_peninsula_back_takes_a_finished_panel_and_the_top_runs_past_it():
    r = _estimate(include_countertop=True, countertop_sqft=40, peninsula_back_panel_sqft=14.4)
    material = _line(r, "Peninsula Back Panel - Stock (Material)")
    install = _line(r, "Peninsula Back Panel Installation")
    assert material.quantity == install.quantity == 14.4
    # Priced as an island's back panel is.
    island = _estimate([_box("B30", 30, location="island")], island_back_panel_sqft=10)
    assert material.unit_price == _line(island, "Island Back Panel - Stock (Material)").unit_price
    assert install.unit_price == _line(island, "Island Back Panel Installation").unit_price
    assert material.location == install.location == "perimeter"
    assert "Overhangs the open back of the peninsula" in _line(r, "Countertop - ").notes
    assert not [li for li in _estimate().line_items if "Peninsula" in li.description]


def test_a_blind_corner_sink_base_sizes_its_sink_to_the_open_part():
    r = _estimate(
        [_box("SBBC54", 54, "blind_corner_sink"), _box("SB36", 36, "sink_base")],
        include_plumbing=True,
    )
    sinks = [li for li in r.line_items if "Undermount SS" in li.description]
    assert [s.description for s in sinks] == [
        'Undermount SS Single Bowl Sink 33" - supply only',
        'Undermount SS Single Bowl Sink 27" - supply only',
    ]
    assert sinks[1].notes.endswith('sized for the 30" open part of a 54"W blind corner sink base')
    # Two sinks: the second one's hookup, and a faucet each.
    assert _line(r, "Additional Sink Hookup").quantity == 1
    assert _line(r, "Pull-Down Kitchen Faucet").quantity == 2


def test_a_blind_corner_sink_base_is_a_catalog_size_on_its_own_supply_line():
    r = _estimate([_box("SBBC57", 57, "blind_corner_sink"), _box("B57", 57)])
    supply = [li.description for li in r.line_items if "Base Cabinets" in li.description]
    # A plain 57" base is a custom box; the sink corner is made at 57".
    assert supply == ["Base Cabinets - Blind Corner Sink - Stock", "Base Cabinets - Stock (Non-Standard Width)"]


def test_a_plain_blind_corner_quotes_no_sink():
    r = _estimate([_box("BBC45", 45, "blind_corner")], include_plumbing=True)
    # Only the fallback sink, as for a kitchen with no sink base drawn.
    assert [li.description for li in r.line_items if "Undermount SS" in li.description] == [
        'Undermount SS Single Bowl Sink 27" - supply only',
    ]


# ── From saving the estimate to its PDF ──

@compiles(JSONB, 'sqlite')
def _jsonb_on_sqlite(type_, compiler, **kw):
    return 'JSON'


@pytest.fixture
def service(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'kitchen.db'}")
    for model in (PriceBook, UnitPriceOverride, Client, Claim, CabinetEstimate, CabinetBox, CabinetEstimateLineItem,
                  CabinetEstimateHistory, CabinetSketch, Product):
        model.__table__.create(engine)
    s = SQLAlchemySession(sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)())
    yield CabinetEstimateService(s)
    s.close()


def new_job(service):
    return service.create_estimate(CabinetEstimateCreate(
        project_type="insurance", property_address="12 Elm St", zip_code="20850", tier="Stock",
        include_countertop=True, countertop_material="Quartz", countertop_sqft=42, countertop_angled_corners=3,
        peninsula_back_panel_sqft=14.4, include_plumbing=True,
        boxes=[
            CabinetBoxCreate(code="SBBC54", cab_type="base", width_inches=54, height_inches=34.5,
                             is_specialty=True, specialty_type="blind_corner_sink"),
            CabinetBoxCreate(code="BBC45", cab_type="base", width_inches=45, height_inches=34.5,
                             is_specialty=True, specialty_type="blind_corner"),
            CabinetBoxCreate(code="B36", cab_type="base", width_inches=36, height_inches=34.5),
        ],
    ))


def test_the_fields_are_saved_and_calculated(service):
    job = new_job(service)
    assert job["countertop_angled_corners"] == 3
    assert job["peninsula_back_panel_sqft"] == 14.4
    assert sorted(b["code"] for b in job["boxes"]) == ["B36", "BBC45", "SBBC54"]
    names = {li["description"]: li for li in service.calculate(job["id"])["line_items"]}
    assert names["Countertop - Quartz (supply + install)"]["quantity"] == pytest.approx(42)
    extra = names["Countertop - Quartz - Extra Slab for Angled Pieces (material only)"]
    assert extra["quantity"] == pytest.approx(8.4)
    assert "Peninsula Back Panel Installation" in names
    assert 'Undermount SS Single Bowl Sink 27" - supply only' in names


def test_an_upgrade_option_keeps_them(service):
    option = service.add_option(service.calculate(new_job(service)["id"])["id"])
    assert option["countertop_angled_corners"] == 3
    assert "blind_corner_sink" in {b["specialty_type"] for b in option["boxes"]}


def test_the_purchase_order_says_what_the_sink_corner_is(service):
    order = service.get_purchase_order(new_job(service)["id"])
    described = {(i["code"], i["description"], i["qty"]) for i in order["items"]}
    assert (
        "SBBC54",
        'Base Cabinet SBBC54 (54"W x 34.5"H) - Blind Corner Sink Base (24" blind end, the sink in the open part:'
        ' false front, no drawer; order the blind end left or right)',
        1,
    ) in described
    assert ("BBC45", 'Base Cabinet BBC45 (45"W x 34.5"H)', 1) in described


def test_the_pdf_explains_the_angled_top(service):
    pypdf = pytest.importorskip("pypdf")
    estimate = service.calculate(new_job(service)["id"])
    text = " ".join(
        " ".join((page.extract_text() or "").split())
        for page in pypdf.PdfReader(CabinetExportService().generate_pdf(estimate)).pages
    )
    assert "Cut to the angled walls: 3 angled corners, templated on site" in text
    assert "20% extra slab for the angled pieces" in text
    assert "Peninsula Back Panel" in text
