"""The wall behind the range hood tiled on up in the backsplash's tile: priced at
the backsplash's rate on a line of its own, and carried from saving the
estimate through its calculation and an upgrade option."""

from pathlib import Path
import sys

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app.main  # noqa: E402,F401
from app.domains.unit_prices.models import PriceBook, UnitPriceOverride  # noqa: E402
from app.core.database_factory import SQLAlchemySession  # noqa: E402
from app.domains.cabinet_estimate.calculator import BoxInput, calculate_estimate  # noqa: E402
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

HOOD_LINE = "wall behind the range hood"


def _estimate(**kw):
    box = BoxInput(
        code="B36", cab_type="base", location="perimeter", width_inches=36, height_inches=34.5,
        is_specialty=False, specialty_type=None, has_glass_door=False, qty=1,
    )
    return calculate_estimate(
        [box], "Stock", "22030", include_demo=False, include_delivery=False,
        include_backsplash=True, backsplash_type="subway_tile", backsplash_sqft=30, **kw,
    )


def _lines(result):
    return [li for li in result.line_items if li.category == "backsplash"]


def test_the_wall_behind_the_hood_is_its_own_line_at_the_backsplash_rate():
    backsplash, hood = _lines(_estimate(include_hood_wall_tile=True, hood_wall_tile_sqft=8.8))
    assert backsplash.description == "Backsplash - Subway Tile (supply + install)"
    assert hood.description == f"Backsplash - Subway Tile, {HOOD_LINE} (supply + install)"
    assert hood.quantity == 8.8
    assert hood.unit == "SF"
    assert hood.unit_price == backsplash.unit_price
    assert hood.total == pytest.approx(8.8 * backsplash.unit_price, abs=0.01)
    assert hood.material_share == backsplash.material_share


def test_none_unless_ticked_with_an_area_and_the_backsplash_on():
    assert len(_lines(_estimate(include_hood_wall_tile=False, hood_wall_tile_sqft=8.8))) == 1
    assert len(_lines(_estimate(include_hood_wall_tile=True, hood_wall_tile_sqft=0))) == 1
    assert len(_lines(_estimate(include_hood_wall_tile=True))) == 1
    off = calculate_estimate(
        [BoxInput(code="B36", cab_type="base", location="perimeter", width_inches=36, height_inches=34.5,
                  is_specialty=False, specialty_type=None, has_glass_door=False, qty=1)],
        "Stock", "22030", include_demo=False, include_delivery=False,
        include_backsplash=False, backsplash_type="subway_tile", backsplash_sqft=30,
        include_hood_wall_tile=True, hood_wall_tile_sqft=8.8,
    )
    assert _lines(off) == []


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
        include_backsplash=True, backsplash_type="subway_tile", backsplash_sqft=30,
        include_hood_wall_tile=True, hood_wall_tile_sqft=12.5,
        boxes=[CabinetBoxCreate(code="B36", cab_type="base", width_inches=36, height_inches=34.5)],
    ))


def test_saved_calculated_and_kept_by_an_option(service):
    job = new_job(service)
    assert job["include_hood_wall_tile"] is True
    assert job["hood_wall_tile_sqft"] == 12.5
    lines = {li["description"]: li for li in service.calculate(job["id"])["line_items"]}
    assert lines[f"Backsplash - Subway Tile, {HOOD_LINE} (supply + install)"]["quantity"] == 12.5
    option = service.add_option(job["id"])
    assert option["include_hood_wall_tile"] is True
    assert option["hood_wall_tile_sqft"] == 12.5


def test_unticked_on_save_takes_the_line_off(service):
    from app.domains.cabinet_estimate.schemas import CabinetEstimateUpdate

    job = new_job(service)
    service.update_estimate(job["id"], CabinetEstimateUpdate(include_hood_wall_tile=False))
    lines = service.calculate(job["id"])["line_items"]
    assert not [li for li in lines if HOOD_LINE in li["description"]]
