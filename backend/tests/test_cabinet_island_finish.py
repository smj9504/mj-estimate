"""An island finished like furniture: a shaker or beadboard back and ends,
decorative posts at its corners, and top corners clipped at 45° or rounded.
Priced, explained on the line, and carried from saving the estimate through
its calculation and PDF."""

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
from app.domains.cabinet_estimate.pricing import (  # noqa: E402
    COUNTERTOP_SHAPED_CORNER_EACH,
    ISLAND_PANEL_PRICING,
    ISLAND_PANEL_STYLE_PREMIUM,
    ISLAND_POST_PRICING,
)
from app.domains.cabinet_estimate.schemas import CabinetBoxCreate, CabinetEstimateCreate  # noqa: E402
from app.domains.cabinet_estimate.service import CabinetEstimateService  # noqa: E402
from app.domains.cabinet_estimate.sketch_models import CabinetSketch  # noqa: E402
from app.domains.client.models import Claim, Client  # noqa: E402
from app.domains.product_library.models import Product  # noqa: E402


def _island(code="B30", width=30):
    return BoxInput(
        code=code, cab_type="base", location="island", width_inches=width,
        height_inches=34.5, is_specialty=False, specialty_type=None,
        has_glass_door=False, qty=1,
    )


def _estimate(boxes=None, tier="Semi-Custom", **kw):
    return calculate_estimate(
        boxes or [_island(), _island(), _island()], tier, "22030",
        include_demo=False, include_delivery=False, **kw,
    )


def _line(result, start):
    [li] = [li for li in result.line_items if li.description.startswith(start)]
    return li


def _lines(result, part):
    return [li for li in result.line_items if part in li.description]


FLAT = dict(island_back_panel_sqft=21.6, island_end_panel_sqft=11.5)
SEMI = "Semi-Custom"


def _flat():
    return _estimate(**FLAT)


def test_a_flat_back_is_priced_as_before():
    r = _flat()
    back = _line(r, "Island Back Panel - Semi-Custom (Material)")
    assert back.notes == "Finished panel to match cabinet"
    assert _line(r, "Island Back Panel Installation")
    assert _line(r, "Island End Panel - Semi-Custom (Material)")


def test_shaker_frames_add_to_the_back_and_end_panels_and_say_so():
    flat = _flat()
    r = _estimate(**FLAT, island_panel_style="shaker")
    back = _line(r, "Island Back Panel - Semi-Custom, Shaker Frame Panels (Material)")
    base = ISLAND_PANEL_PRICING["back_panel_per_sf"][SEMI]
    # The premium goes on the panel's rate, through the same multipliers.
    assert back.unit_price == pytest.approx(
        _line(flat, "Island Back Panel - Semi-Custom (Material)").unit_price
        * (base + ISLAND_PANEL_STYLE_PREMIUM["shaker_per_sf"][SEMI]) / base, abs=0.02,
    )
    assert "shaker frames applied" in back.notes
    install = _line(r, "Island Back Panel, Shaker Frame Panels Installation")
    inst = ISLAND_PANEL_PRICING["install_per_sf"]
    assert install.unit_price == pytest.approx(
        _line(flat, "Island Back Panel Installation").unit_price
        * (inst + ISLAND_PANEL_STYLE_PREMIUM["shaker_install_per_sf"]) / inst, abs=0.02,
    )
    end = _line(r, "Island End Panel - Semi-Custom, Shaker Frame Panels (Material)")
    end_base = ISLAND_PANEL_PRICING["end_panel_per_sf"][SEMI]
    assert end.unit_price == pytest.approx(
        _line(flat, "Island End Panel - Semi-Custom (Material)").unit_price
        * (end_base + ISLAND_PANEL_STYLE_PREMIUM["shaker_per_sf"][SEMI]) / end_base, abs=0.02,
    )


def test_beadboard_is_its_own_premium():
    r = _estimate(**FLAT, island_panel_style="beadboard")
    back = _line(r, "Island Back Panel - Semi-Custom, Beadboard (Material)")
    base = ISLAND_PANEL_PRICING["back_panel_per_sf"][SEMI]
    assert back.unit_price == pytest.approx(
        _line(_flat(), "Island Back Panel - Semi-Custom (Material)").unit_price
        * (base + ISLAND_PANEL_STYLE_PREMIUM["beadboard_per_sf"][SEMI]) / base, abs=0.02,
    )
    assert "beadboard" in back.notes


def test_an_unknown_style_falls_back_to_flat():
    r = _estimate(island_back_panel_sqft=20, island_panel_style="carved")
    assert _line(r, "Island Back Panel - Semi-Custom (Material)")


def test_posts_are_priced_each_with_where_they_stand():
    flat = _flat()
    r = _estimate(**FLAT, island_posts="corners", island_post_count=5)
    material = _line(r, "Island Decorative Post (Pilaster) - Semi-Custom (Material)")
    assert material.quantity == 5
    # Supply like the panels: the same multipliers on the table rate.
    panel = _line(flat, "Island Back Panel - Semi-Custom (Material)")
    assert material.unit_price == pytest.approx(
        panel.unit_price * ISLAND_POST_PRICING[SEMI] / ISLAND_PANEL_PRICING["back_panel_per_sf"][SEMI], abs=0.02,
    )
    assert material.notes.endswith("at the corners")
    install = _line(r, "Island Decorative Post Installation")
    assert install.quantity == 5
    assert install.unit_price == pytest.approx(
        _line(flat, "Island Back Panel Installation").unit_price
        * ISLAND_POST_PRICING["install_each"] / ISLAND_PANEL_PRICING["install_per_sf"], abs=0.02,
    )
    between = _line(_estimate(island_posts="corners_between", island_post_count=7), "Island Decorative Post (Pilaster)")
    assert between.notes.endswith("at the corners and between the back panels")
    # Placed one by one on the Sketch: priced the same, each one counted.
    placed = _estimate(island_posts="custom", island_post_count=3)
    material = _line(placed, "Island Decorative Post (Pilaster)")
    assert (material.quantity, material.notes.endswith("placed as the plan shows")) == (3, True)
    assert _line(placed, "Island Decorative Post Installation").quantity == 3
    text = " ".join(placed.methodology_lines) if hasattr(placed, "methodology_lines") else str(placed)
    assert "3 decorative posts placed as the plan shows" in text


def test_no_posts_without_a_rule_or_an_island():
    assert not _lines(_estimate(island_posts="none", island_post_count=4), "Post")
    perimeter = BoxInput(
        code="B30", cab_type="base", location="perimeter", width_inches=30, height_inches=34.5,
        is_specialty=False, specialty_type=None, has_glass_door=False, qty=1,
    )
    assert not _lines(_estimate([perimeter], island_posts="corners", island_post_count=4), "Post")


def test_a_prefab_island_takes_no_finish():
    r = _estimate(
        island_type="prefab", island_prefab_size="medium", island_panel_style="shaker",
        island_back_panel_sqft=20, island_posts="corners", island_post_count=4,
        island_countertop_clipped_corners=1, include_countertop=True, island_countertop_sqft=20,
    )
    assert not _lines(r, "Post")
    assert not _lines(r, "Clipped")


def test_clipped_and_rounded_corners_are_a_fee_each_on_the_full_rectangle():
    r = _estimate(
        include_countertop=True, countertop_material="Quartz", island_countertop_sqft=17.4,
        island_countertop_clipped_corners=1, island_countertop_rounded_corners=2,
    )
    top = _line(r, "Island Countertop - ")
    # No extra slab: that is for runs that turn at an angle.
    assert top.quantity == 17.4
    assert not top.notes
    clipped = _line(r, "Island Countertop Clipped Corner (45°) - Quartz")
    rounded = _line(r, "Island Countertop Rounded Corner - Quartz")
    assert (clipped.quantity, rounded.quantity) == (1, 2)
    assert clipped.unit_price == rounded.unit_price
    assert rounded.total == pytest.approx(2 * rounded.unit_price)
    assert clipped.location == rounded.location == "island"
    # The island top's own material sets the fee.
    laminate = _estimate(
        include_countertop=True, countertop_material="Quartz", island_countertop_material="Laminate",
        island_countertop_sqft=17.4, island_countertop_rounded_corners=1,
    )
    assert _line(laminate, "Island Countertop Rounded Corner - Laminate").unit_price == pytest.approx(
        rounded.unit_price * COUNTERTOP_SHAPED_CORNER_EACH["Laminate"] / COUNTERTOP_SHAPED_CORNER_EACH["Quartz"], abs=0.02,
    )


def test_a_clipped_corner_cuts_the_island_too():
    r = _estimate(island_countertop_clipped_corners=2)
    framing = _line(r, "Island Clipped Corner - Angled Framing + Fitting - Semi-Custom")
    assert framing.quantity == 2
    # The same work as an angled joint: a filler and fitting.
    joint = _line(_estimate(angled_joint_count=1), "Angled Cabinet Joint")
    assert framing.unit_price == joint.unit_price
    # Without a countertop there is no corner fee, only the framing.
    assert not _lines(r, "Island Countertop Clipped")
    # A rounded corner is the top's alone.
    assert not _lines(_estimate(island_countertop_rounded_corners=2), "Angled Framing")


def test_the_methodology_says_what_the_island_is_finished_in():
    r = _estimate(
        island_panel_style="shaker", island_posts="corners", island_post_count=4,
        include_countertop=True, island_countertop_sqft=17, island_countertop_clipped_corners=1,
    )
    text = " ".join(r.methodology_lines) if hasattr(r, "methodology_lines") else str(r)
    assert "Shaker Frame Panels back and ends, 4 decorative posts at the corners" in text
    assert "Island top corners: 1 clipped, 0 rounded" in text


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
        project_type="remodel", property_address="12 Elm St", zip_code="20850", tier="Semi-Custom",
        include_countertop=True, countertop_material="Quartz", island_countertop_sqft=17.4,
        island_back_panel_sqft=19.2, island_end_panel_sqft=12.5,
        island_panel_style="shaker", island_posts="corners", island_post_count=5,
        island_countertop_clipped_corners=1, island_countertop_rounded_corners=0,
        boxes=[
            CabinetBoxCreate(code="B30", cab_type="base", width_inches=30, height_inches=34.5, location="island", qty=3),
        ],
    ))


def test_the_fields_are_saved_and_calculated(service):
    job = new_job(service)
    assert job["island_panel_style"] == "shaker"
    assert (job["island_posts"], job["island_post_count"]) == ("corners", 5)
    assert job["island_countertop_clipped_corners"] == 1
    names = {li["description"]: li for li in service.calculate(job["id"])["line_items"]}
    assert names["Island Decorative Post (Pilaster) - Semi-Custom (Material)"]["quantity"] == 5
    assert "Island Countertop Clipped Corner (45°) - Quartz" in names
    assert "Island Back Panel - Semi-Custom, Shaker Frame Panels (Material)" in names


def test_a_new_estimate_is_flat_with_no_posts(service):
    job = service.create_estimate(CabinetEstimateCreate(
        project_type="remodel", property_address="3 Oak Ct", zip_code="20850", tier="Stock",
    ))
    assert (job["island_panel_style"], job["island_posts"], job["island_post_count"]) == ("flat", "none", 0)


def test_an_upgrade_option_keeps_the_finish(service):
    option = service.add_option(service.calculate(new_job(service)["id"])["id"])
    assert option["island_panel_style"] == "shaker"
    assert option["island_post_count"] == 5
    assert option["island_countertop_clipped_corners"] == 1


def test_the_pdf_lists_the_finish(service):
    pypdf = pytest.importorskip("pypdf")
    estimate = service.calculate(new_job(service)["id"])
    text = " ".join(
        " ".join((page.extract_text() or "").split())
        for page in pypdf.PdfReader(CabinetExportService().generate_pdf(estimate)).pages
    )
    assert "Shaker Frame Panels" in text
    assert "Decorative Post" in text
    assert "Clipped Corner" in text
