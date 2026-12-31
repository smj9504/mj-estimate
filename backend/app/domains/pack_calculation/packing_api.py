"""
Packing Estimate API endpoints

New endpoints for the integrated packing estimation system.
Supports Quick Estimate and Photo AI modes with
client/company DB integration.
"""

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response, StreamingResponse
import asyncio
import json
import logging
from sqlalchemy.orm import Session, joinedload
from typing import Optional

from app.core.database_factory import get_db
from app.domains.auth.company_scope import (
    can_see_document,
    claim_condition,
    document_condition,
    require_claim,
    require_document,
    scoped,
)
from app.domains.auth.dependencies import get_current_user, require_screen
from app.domains.auth.price_access import require_price_company
from app.domains.staff.models import Staff

from .packing_schemas import (
    QuickEstimateRequest,
    RoomsEstimateRequest,
    EstimateResponse,
    RoomPhotoAnalysisRequest,
    RoomAnalysisResponse,
    BatchRoomAnalysisRequest,
    MasterContentRequest,
    MasterContentResponse,
    SubmitCorrectionsRequest,
    SubmitCorrectionsResponse,
    AddPackingPhotosRequest,
    DetectedContentItem,
    MovePackingPhotosRequest,
    RemovePackingPhotosRequest,
    PackingReportRequest,
)
from . import packing_photos
from .item_plan import (
    METHODS,
    SIZES,
    WEIGHT_CLASS_LB,
    apply_plan,
    default_method,
    flags_for_storage,
    flags_from_storage,
    quantity_exponent,
    weight_class_from_lb,
)
from .models import (
    PackCalculation, PackRoom, PackItem,
    PackEstimateMode, PackEstimateStatus,
    PackingPrice, PackingPhoto,
)
from .packing_service import MATERIAL_DISPLAYS, material_group, material_section_lines, section_totals
from .presets import get_presets_by_category
from .room_count import count_rooms
from .seed_prices import seed_packing_prices

router = APIRouter(
    prefix="/packing-estimate",
    tags=["packing_estimate"],
)
logger = logging.getLogger(__name__)


def _require_estimate(db, staff, calc_id: str) -> None:
    require_document(db, staff, PackCalculation, calc_id, "Estimate")


# ── Estimate Calculation ──────────────────────

@router.post(
    "/quick-estimate",
    response_model=EstimateResponse,
)
def quick_estimate(
    request: QuickEstimateRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Calculate packing estimate from room presets."""
    from .packing_service import EstimateCalculator
    if request.claim_id:
        require_claim(db, current_user, request.claim_id)
    existing = _estimate_to_save_over(db, current_user, request)
    calc = EstimateCalculator(
        db, company_id=request.company_id
    )
    result = calc.calculate_estimate(request)

    # Save to DB
    pack_calc = _save_calculation(
        db, request, result,
        current_user.id, PackEstimateMode.QUICK, existing,
    )
    result.id = str(pack_calc.id)

    return result


@router.post(
    "/content-estimate",
    response_model=EstimateResponse,
)
def content_estimate(
    request: RoomsEstimateRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Calculate packing estimate from detected items
    (Photo AI mode)."""
    from .packing_service import EstimateCalculator
    if request.claim_id:
        require_claim(db, current_user, request.claim_id)
    existing = _estimate_to_save_over(db, current_user, request)
    calc = EstimateCalculator(
        db, company_id=request.company_id
    )
    result = calc.calculate_estimate_from_content(request)

    pack_calc = _save_calculation(
        db, request, result,
        current_user.id, PackEstimateMode.PHOTO_AI, existing,
    )
    result.id = str(pack_calc.id)

    return result


# ── Item Plan ─────────────────────────────────

@router.post(
    "/item-plan",
    response_model=DetectedContentItem,
)
def plan_content_item(
    item: DetectedContentItem,
    current_user: Staff = Depends(get_current_user),
):
    """What an item's attributes mean for its packing method, materials and
    labor, after the estimator changes one by hand."""
    apply_plan(item)
    return item


# ── Room Photo Analysis ───────────────────────

@router.post(
    "/analyze-room",
    response_model=RoomAnalysisResponse,
)
async def analyze_room(
    request: RoomPhotoAnalysisRequest,
    current_user: Staff = Depends(get_current_user),
):
    """Analyze room photos with Claude Vision API."""
    from .vision import analyze_room_photos
    result = await analyze_room_photos(
        room_name=request.room_name,
        images=request.images,
        existing_items=request.existing_items or None,
    )
    return result


@router.post("/convert-photo")
async def convert_photo(
    file: UploadFile = File(...),
    current_user: Staff = Depends(get_current_user),
):
    """Re-encode a photo the browser can't show (e.g. iPhone HEIC) as JPEG."""
    from .vision import convert_photo_to_jpeg
    data = await file.read()
    # PIL decode/re-encode is CPU-bound; keep it off the event loop
    image = await asyncio.to_thread(convert_photo_to_jpeg, data)
    return {"image": image}


@router.post("/analyze-batch")
def analyze_batch(
    request: BatchRoomAnalysisRequest,
    current_user: Staff = Depends(get_current_user),
):
    """Batch analyze multiple rooms with SSE streaming."""
    from .vision import analyze_room_photos

    async def generate():
        succeeded = 0
        failed = 0
        failed_rooms = []

        for i, room in enumerate(request.rooms):
            try:
                result = await analyze_room_photos(
                    room_name=room.room_name,
                    images=room.images,
                    existing_items=(
                        [{"name": e.name, "quantity": e.quantity}
                         for e in room.existing_items]
                        if room.existing_items else None
                    ),
                )
                event = {
                    "event": "room_result",
                    "batch_id": request.batch_id,
                    "room_index": i,
                    "total_rooms": len(request.rooms),
                    "status": "success",
                    "room_name": room.room_name,
                    "result": result.model_dump(),
                }
                succeeded += 1
            except Exception as e:
                event = {
                    "event": "room_result",
                    "batch_id": request.batch_id,
                    "room_index": i,
                    "total_rooms": len(request.rooms),
                    "status": "error",
                    "room_name": room.room_name,
                    "error_message": str(e),
                }
                failed += 1
                failed_rooms.append(room.room_name)

            yield f"data: {json.dumps(event)}\n\n"

            if i < len(request.rooms) - 1:
                await asyncio.sleep(1)

        complete = {
            "event": "batch_complete",
            "batch_id": request.batch_id,
            "total_rooms": len(request.rooms),
            "succeeded": succeeded,
            "failed": failed,
            "failed_rooms": failed_rooms,
        }
        yield f"data: {json.dumps(complete)}\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
    )


# ── Claim Packing Photos ──────────────────────

def _require_packing_claim(db, staff, claim_id: str) -> None:
    require_claim(db, staff, claim_id)
    packing_photos.require_claim_row(db, claim_id)


@router.get("/claims/with-photos")
def list_claims_with_packing_photos(
    search: Optional[str] = None,
    limit: int = 50,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Claims with packing photos, most recently picked first, for the
    builder's Load from claim."""
    condition = claim_condition(db, current_user, PackingPhoto.claim_id)
    return {"claims": packing_photos.claims_with_photos(
        db, condition, search, max(1, min(limit, 100)),
    )}


@router.get("/claims/{claim_id}/photos")
def list_claim_packing_photos(
    claim_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """The claim's photos picked for its packing estimate, room by room."""
    _require_packing_claim(db, current_user, claim_id)
    return {"photos": packing_photos.list_photos(db, claim_id)}


@router.post("/claims/{claim_id}/photos")
def add_claim_packing_photos(
    claim_id: str,
    request: AddPackingPhotosRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """File claim photos by room (moves ones already filed)."""
    _require_packing_claim(db, current_user, claim_id)
    packing_photos.add_photos(db, claim_id, request.room_name, request.photos, current_user.id)
    return {"photos": packing_photos.list_photos(db, claim_id)}


@router.patch("/claims/{claim_id}/photos")
def move_claim_packing_photos(
    claim_id: str,
    request: MovePackingPhotosRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Move packing photos to a room; moving a whole room renames it."""
    _require_packing_claim(db, current_user, claim_id)
    packing_photos.move_photos(db, claim_id, request.ids, request.room_name)
    return {"photos": packing_photos.list_photos(db, claim_id)}


@router.post("/claims/{claim_id}/photos/remove")
def remove_claim_packing_photos(
    claim_id: str,
    request: RemovePackingPhotosRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Take photos out of the packing set; the photos themselves stay."""
    _require_packing_claim(db, current_user, claim_id)
    packing_photos.remove_photos(db, claim_id, request.ids)
    return {"photos": packing_photos.list_photos(db, claim_id)}


@router.get("/claims/{claim_id}/photos/{entry_id}/image")
async def get_claim_packing_photo_image(
    claim_id: str,
    entry_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """One packing photo as base64 JPEG, sized for the AI analysis."""
    _require_packing_claim(db, current_user, claim_id)
    image = await packing_photos.load_image(db, claim_id, entry_id)
    return {"image": image}


# ── Master Content List ───────────────────────

@router.post(
    "/master-content",
    response_model=MasterContentResponse,
)
def master_content(
    request: MasterContentRequest,
    current_user: Staff = Depends(get_current_user),
):
    """Aggregate all detected items across rooms."""
    from .vision import build_master_content_list
    return build_master_content_list(request.rooms)


# ── Corrections ───────────────────────────────

@router.post(
    "/corrections",
    response_model=SubmitCorrectionsResponse,
)
def submit_corrections(
    request: SubmitCorrectionsRequest,
    current_user: Staff = Depends(get_current_user),
):
    """Submit item corrections for ML training."""
    return SubmitCorrectionsResponse(
        saved=len(request.corrections)
    )


# ── Presets ───────────────────────────────────

@router.get("/presets")
def get_presets():
    """Get all room presets grouped by category."""
    return get_presets_by_category()


# ── Prices Management ─────────────────────────

@router.get("/prices")
def get_prices(
    company_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Get packing prices for the company."""
    query = db.query(PackingPrice).filter(
        PackingPrice.is_active.is_(True)
    )
    if company_id:
        query = query.filter(
            PackingPrice.company_id == company_id
        )
    items = query.all()

    if not items:
        count = seed_packing_prices(db)
        if count > 0:
            items = db.query(PackingPrice).filter(
                PackingPrice.is_active.is_(True)
            ).all()

    return [
        {
            "id": str(p.id),
            "code": p.code,
            "name": p.name,
            "unit": p.unit,
            "unit_price": p.unit_price,
            "cat": p.category,
            "is_taxable": p.is_taxable,
        }
        for p in items
    ]


@router.patch("/prices/{price_id}")
def update_price(
    price_id: str,
    update: dict,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(require_screen("pack_calculator")),
):
    """Update a packing price: a company's own by its people, a default
    (no company) by an admin."""
    price = db.query(PackingPrice).filter(
        PackingPrice.id == price_id
    ).first()
    if not price:
        raise HTTPException(404, "Price not found")
    require_price_company(db, current_user, price.company_id)

    if "unit_price" in update:
        price.unit_price = update["unit_price"]
    if "name" in update:
        price.name = update["name"]

    db.commit()
    return {"id": str(price.id), "updated": True}


@router.post("/prices/seed")
def seed_prices(
    company_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(require_screen("pack_calculator")),
):
    """Seed default packing prices (for every company: admins only)."""
    company_id = require_price_company(db, current_user, company_id)
    count = seed_packing_prices(
        db,
        company_id=company_id,
        created_by_id=current_user.id,
    )
    return {"created": count}


# ── CRUD ──────────────────────────────────────

@router.get("/list")
def list_estimates(
    client_id: Optional[str] = None,
    company_id: Optional[str] = None,
    claim_id: Optional[str] = None,
    status: Optional[str] = None,
    skip: int = 0,
    limit: int = 50,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """List packing estimates with optional filters."""
    scope = document_condition(
        db, current_user, PackCalculation.claim_id, PackCalculation.company_id
    )
    query = scoped(db.query(PackCalculation), scope).options(
        joinedload(PackCalculation.client),
        joinedload(PackCalculation.company),
    ).order_by(
        PackCalculation.created_at.desc()
    )
    if client_id:
        query = query.filter(
            PackCalculation.client_id == client_id
        )
    if company_id:
        query = query.filter(
            PackCalculation.company_id == company_id
        )
    if claim_id:
        query = query.filter(
            PackCalculation.claim_id == claim_id
        )
    if status:
        query = query.filter(
            PackCalculation.status == status
        )

    # Count without joinedload for efficiency
    count_query = scoped(db.query(PackCalculation.id), scope)
    if client_id:
        count_query = count_query.filter(
            PackCalculation.client_id == client_id
        )
    if company_id:
        count_query = count_query.filter(
            PackCalculation.company_id == company_id
        )
    if claim_id:
        count_query = count_query.filter(
            PackCalculation.claim_id == claim_id
        )
    if status:
        count_query = count_query.filter(
            PackCalculation.status == status
        )
    total = count_query.count()
    items = query.offset(skip).limit(limit).all()

    return {
        "total": total,
        "items": [
            _calc_to_summary(c) for c in items
        ],
    }


@router.get("/{calc_id}")
def get_estimate(
    calc_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Get a packing estimate by ID."""
    _require_estimate(db, current_user, calc_id)
    calc = db.query(PackCalculation).options(
        joinedload(PackCalculation.client),
        joinedload(PackCalculation.company),
    ).filter(
        PackCalculation.id == calc_id
    ).first()
    if not calc:
        raise HTTPException(404, "Estimate not found")
    return _calc_to_detail(calc, db)


@router.put("/{calc_id}")
def update_estimate(
    calc_id: str,
    update: dict,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Update a packing estimate (status, sections, etc.)."""
    _require_estimate(db, current_user, calc_id)
    calc = db.query(PackCalculation).filter(
        PackCalculation.id == calc_id
    ).first()
    if not calc:
        raise HTTPException(404, "Estimate not found")
    # Moving it onto another claim needs that claim to be visible
    if update.get("claim_id") and str(update["claim_id"]) != str(calc.claim_id or ""):
        require_claim(db, current_user, update["claim_id"])
    # Moving it under another company mustn't take it out of their own sight
    if update.get("company_id") and str(update["company_id"]) != str(calc.company_id or ""):
        if not can_see_document(db, current_user, update.get("claim_id", calc.claim_id), update["company_id"]):
            raise HTTPException(400, "You can only move this estimate to a company you belong to")

    # The page sends a status's value ('completed'); the column stores the member
    if isinstance(update.get("status"), str):
        try:
            update["status"] = PackEstimateStatus(update["status"].lower())
        except ValueError:
            raise HTTPException(422, f"Unknown status: {update['status']}")

    # Supplements are set below, with the totals they move
    updatable = [
        "calculation_name", "status", "notes",
        "sections", "section_details",
        "subtotal", "op_amount", "contingency_amount",
        "client_id", "company_id", "claim_id",
    ]
    for field in updatable:
        if field in update:
            setattr(calc, field, update[field])
    if {"sections", "section_details", "subtotal", "op_amount", "contingency_amount"} & update.keys():
        _add_up(calc, update)
    if "material_display" in update:
        _set_material_display(calc, update["material_display"])
    if "supplements" in update:
        _set_supplements(calc, update["supplements"])

    calc.updated_by_id = current_user.id
    db.commit()
    return {"id": str(calc.id), "updated": True}


def _add_up(calc: PackCalculation, update: dict) -> None:
    """Every total follows from the lines after an edit: a line is its qty x rate, a
    section its lines, the subtotal its sections, then O&P, contingency and the total."""
    if "section_details" in update:
        details = {}
        try:
            for name, detail in (calc.section_details or {}).items():
                lines = [
                    {**line, "amount": round(float(line["qty"]) * float(line["rate"]), 2)}
                    for line in detail["lines"]
                ]
                if lines:
                    details[name] = {**detail, "lines": lines}
        except (AttributeError, KeyError, TypeError, ValueError):
            raise HTTPException(422, "Each section needs lines with a qty and a rate")
        calc.section_details = details
        calc.sections = section_totals(details)
    if {"sections", "section_details"} & update.keys():
        calc.subtotal = round(sum((calc.sections or {}).values()), 2)
    if "op_amount" not in update:
        calc.op_amount = round((calc.subtotal or 0) * (calc.op_rate or 0) / 100, 2) if calc.include_op else 0
    if "contingency_amount" not in update:
        calc.contingency_amount = (
            round((calc.subtotal or 0) * (calc.contingency_rate or 0) / 100, 2) if calc.include_contingency else 0
        )
    _set_grand_total(calc)


def _set_grand_total(calc: PackCalculation) -> None:
    calc.grand_total = round(
        (calc.subtotal or 0) + (calc.op_amount or 0)
        + (calc.supplements_total or 0) + (calc.contingency_amount or 0),
        2,
    )


def _set_supplements(calc: PackCalculation, changes) -> None:
    """Turn a saved estimate's supplements off or on, or change their amounts; the
    supplements total and the grand total follow. Adding one is a recalculation,
    since its reason comes from the rooms."""
    if not isinstance(changes, list):
        raise HTTPException(422, "supplements must be a list")
    by_key = {c.get("key"): c for c in changes if isinstance(c, dict)}
    supplements = []
    for saved in calc.supplements or []:
        change = by_key.get(saved.get("key"))
        if change is not None:
            amount = change.get("amount", saved.get("amount", 0))
            if not isinstance(amount, (int, float)) or amount < 0:
                raise HTTPException(422, f"{saved.get('name')}: the amount can't be negative")
            saved = {**saved, "amount": round(float(amount), 2), "enabled": bool(change.get("enabled", True))}
        supplements.append(saved)
    calc.supplements = supplements
    calc.supplements_total = round(sum(s.get("amount") or 0 for s in supplements if s.get("enabled")), 2)
    _set_grand_total(calc)


def _set_material_display(calc: PackCalculation, display) -> None:
    """Show a saved estimate's materials itemized or grouped. Its Materials lines
    are made again from its material table, so the total stays where it is."""
    if display not in MATERIAL_DISPLAYS:
        raise HTTPException(422, f"material_display must be one of {', '.join(MATERIAL_DISPLAYS)}")
    if display == (calc.material_display or "itemized"):
        return
    table = calc.material_details or []
    if table:
        section_details = dict(calc.section_details or {})
        lines = (section_details.get("Materials") or {}).get("lines") or []
        table_total = round(sum(m.get("total") or 0 for m in table), 2)
        if abs(table_total - round((calc.sections or {}).get("Materials") or 0, 2)) > 0.01:
            raise HTTPException(
                409,
                "This estimate's materials don't add up to its Materials section yet. "
                "Recalculate it to change how its materials show.",
            )
        # Older tables don't keep each material's description (its line does) or group
        described = {line.get("name"): line.get("detail") or "" for line in lines}
        table = [
            {
                **m,
                "detail": m.get("detail") or described.get(m.get("name"), ""),
                "group": m.get("group") or material_group(m.get("code", "")),
            }
            for m in table
        ]
        section_details["Materials"] = {"lines": material_section_lines(table, display)}
        calc.material_details = table
        calc.section_details = section_details
    calc.material_display = display


@router.delete("/{calc_id}")
def delete_estimate(
    calc_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Delete a packing estimate."""
    _require_estimate(db, current_user, calc_id)
    calc = db.query(PackCalculation).filter(
        PackCalculation.id == calc_id
    ).first()
    if not calc:
        raise HTTPException(404, "Estimate not found")

    photo_ids = packing_photos.estimate_photo_ids(db, calc_id)
    db.delete(calc)
    db.commit()
    try:
        packing_photos.delete_unused_room_photos(db, photo_ids)
    except Exception as e:
        # The estimate is gone; a photo left behind isn't worth failing over
        logger.warning(f"Failed to remove the photos of estimate {calc_id}: {e}")
        db.rollback()
    return {"deleted": True}


@router.get("/{calc_id}/photos/{file_id}/image")
async def get_estimate_photo_image(
    calc_id: str,
    file_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """One photo saved with the estimate as base64 JPEG, sized for the AI analysis."""
    _require_estimate(db, current_user, calc_id)
    image = await packing_photos.load_room_photo(db, calc_id, file_id)
    return {"image": image}

# ── Export ────────────────────────────────────

def _load_estimate(db: Session, staff, calc_id: str) -> PackCalculation:
    _require_estimate(db, staff, calc_id)
    calc = db.query(PackCalculation).options(
        joinedload(PackCalculation.client),
        joinedload(PackCalculation.company),
        joinedload(PackCalculation.claim),
    ).filter(PackCalculation.id == calc_id).first()
    if not calc:
        raise HTTPException(404, "Estimate not found")
    return calc


def _pdf_response(data: bytes, filename: str) -> Response:
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/{calc_id}/export/pdf")
def export_estimate_pdf(
    calc_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Export a packing estimate as PDF."""
    from .export import saved_estimate_pdf

    calc = _load_estimate(db, current_user, calc_id)
    return _pdf_response(saved_estimate_pdf(calc), f"packing_estimate_{str(calc.id)[:8]}.pdf")


# ── Report ────────────────────────────────────

def _report_rooms(db: Session, calc: PackCalculation) -> list:
    """The estimate's rooms for its report, each with its items (a quick
    estimate keeps only a count and its notable items) and its photos: the
    ones saved with the estimate, or for an estimate from before rooms kept
    theirs, the claim's packing photos of the room"""
    rooms = _calc_to_detail(calc, db).get("rooms")
    if rooms:
        out = [{
            "room_name": r["room_name"],
            "floor": r.get("floor"),
            "items": r.get("items") or [],
            "saved_photos": packing_photos.saved_room_photos(db, r.get("photos") or []),
        } for r in rooms]
    else:
        out = [{
            "room_name": s.get("room_name") or f"Room {i + 1}",
            "floor": None,
            "items": [],
            "item_count": s.get("item_count") or 0,
            "notable_items": s.get("notable_items") or [],
            "saved_photos": [],
        } for i, s in enumerate(calc.room_summaries or [])]

    photos = (
        packing_photos.estimate_room_photos(
            db, str(calc.claim_id), [r["room_name"] for r in out],
        ) if calc.claim_id and not any(r["saved_photos"] for r in out) else [[] for _ in out]
    )
    for room, entries in zip(out, photos):
        room["photo_entries"] = entries
    return out


def _room_item_count(room: dict) -> int:
    items = room["items"]
    return sum(int(i.get("quantity") or 1) for i in items) if items else int(room.get("item_count") or 0)


def _room_photo_count(room: dict) -> int:
    return len(room["saved_photos"]) + len(room["photo_entries"])


@router.get("/{calc_id}/claim-room-photos")
def get_estimate_claim_room_photos(
    calc_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """For an estimate from before rooms kept their photos: each room's packing
    photos on its claim, the same ones its report shows, as lists of their ids."""
    calc = _load_estimate(db, current_user, calc_id)
    return {"rooms": [
        [str(entry.id) for entry in room["photo_entries"]]
        for room in _report_rooms(db, calc)
    ]}


@router.get("/{calc_id}/report")
def get_report_options(
    calc_id: str,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """What the estimate's report can show: each room's items and photos"""
    calc = _load_estimate(db, current_user, calc_id)
    rooms = _report_rooms(db, calc)
    return {
        "has_claim": bool(calc.claim_id),
        "rooms": [{
            "room_name": r["room_name"],
            "item_count": _room_item_count(r),
            "photo_count": _room_photo_count(r),
        } for r in rooms],
        "item_count": sum(_room_item_count(r) for r in rooms),
        "photo_count": sum(_room_photo_count(r) for r in rooms),
    }


@router.post("/{calc_id}/export/report")
async def export_report_pdf(
    calc_id: str,
    request: PackingReportRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """The estimate's report as PDF: its contents list, its room photos, or
    both, room by room"""
    from .report_pdf import generate_report_pdf

    if not request.contents_list and not request.photos:
        raise HTTPException(400, "Choose the contents list, the photos, or both")
    calc = _load_estimate(db, current_user, calc_id)
    rooms = _report_rooms(db, calc)

    if request.photos:
        if not any(_room_photo_count(r) for r in rooms):
            raise HTTPException(
                400,
                "The claim has no packing photos of this estimate's rooms"
                if calc.claim_id else "This estimate isn't on a claim, so it has no photos",
            )
        entries = [e for r in rooms for e in r["photo_entries"]]
        images = iter(await packing_photos.report_images(db, str(calc.claim_id), entries))
        saved = iter(await packing_photos.report_saved_images(
            db, [file_id for r in rooms for file_id in r["saved_photos"]],
        ))
        for room in rooms:
            loaded = [next(images) for _ in room["photo_entries"]]
            loaded += [next(saved) for _ in room["saved_photos"]]
            room["photos"] = [img for img in loaded if img]
        if not any(r["photos"] for r in rooms) and not request.contents_list:
            raise HTTPException(404, "None of the photos could be loaded")

    client = calc.client
    claim = calc.claim
    company_info = None
    if calc.company:
        from .export import build_company_info
        company_info = build_company_info(calc.company)

    # ReportLab is CPU-bound; keep it off the event loop
    pdf = await asyncio.to_thread(
        generate_report_pdf,
        rooms,
        contents_list=request.contents_list,
        photos=request.photos,
        company_info=company_info,
        client_name=client.display_name if client else None,
        client_phone=client.phone if client else None,
        property_address=calc.project_address,
        claim_number=claim.claim_number if claim else None,
        insurance_company=claim.insurance_company if claim else None,
        estimate_total=(calc.grand_total or 0) if request.estimate_total else None,
    )
    kind = "contents_report" if request.contents_list and request.photos else (
        "contents_list" if request.contents_list else "photo_report"
    )
    return _pdf_response(pdf, f"packing_{kind}_{str(calc.id)[:8]}.pdf")


# ── Helpers ───────────────────────────────────

# Maps request floor strings to DB enum values
_FLOOR_DB = {
    "basement": "BASEMENT",
    "1st": "MAIN_LEVEL",
    "2nd": "SECOND_FLOOR",
    "3rd": "THIRD_FLOOR",
    "4th+": "FOURTH_FLOOR",
}
# Density/Contamination DB enums are lowercase
_DENSITY_DB = {
    "light": "light", "normal": "normal", "dense": "dense",
    "heavy": "heavy", "extreme": "extreme",
}
_CONTAMINATION_DB = {
    "clean": "clean", "gray_water": "gray_water",
    "black_water": "black_water",
}
_FLOOR_FROM_DB = {db: floor for floor, db in _FLOOR_DB.items()}


def _estimate_to_save_over(db: Session, staff, request) -> Optional[PackCalculation]:
    """The estimate a calculation saves over, so recalculating doesn't make another
    one: the one it names, else the claim's own (its latest, should it have more).
    None when it's a new estimate."""
    if request.estimate_id:
        _require_estimate(db, staff, request.estimate_id)
        return db.query(PackCalculation).filter(
            PackCalculation.id == request.estimate_id
        ).first()
    if request.claim_id:
        return db.query(PackCalculation).filter(
            PackCalculation.claim_id == request.claim_id
        ).order_by(PackCalculation.created_at.desc()).first()
    return None


def _save_calculation(
    db: Session,
    request,
    result: EstimateResponse,
    user_id,
    mode: PackEstimateMode,
    existing: Optional[PackCalculation] = None,
) -> PackCalculation:
    """Save calculation result to DB: a new estimate, or over `existing` in place
    (its rooms and items replaced, its name kept unless a new one is given)."""
    old_photo_ids = []
    if existing is not None:
        old_photo_ids = packing_photos.estimate_photo_ids(db, existing.id)
        existing.rooms.clear()
        db.flush()

    values = dict(
        calculation_name=getattr(
            request, 'calculation_name', None
        ) or (existing.calculation_name if existing is not None else None),
        project_address=getattr(
            request, 'project_address', None
        ),
        client_id=getattr(request, 'client_id', None),
        company_id=getattr(request, 'company_id', None),
        claim_id=getattr(request, 'claim_id', None),
        estimate_mode=mode,
        status=PackEstimateStatus.DRAFT,
        crew_size=request.crew_size,
        region=(
            request.region.value
            if hasattr(request.region, 'value')
            else str(request.region)
        ),
        staging_type=(
            request.staging_type.value
            if hasattr(request.staging_type, 'value')
            else str(request.staging_type)
        ),
        include_packback=request.include_packback,
        storage_months=request.storage_months,
        include_op=request.include_op,
        op_rate=request.op_rate,
        include_contingency=getattr(
            request, 'include_contingency', False
        ),
        contingency_rate=getattr(
            request, 'contingency_rate', 0
        ),
        material_display=result.material_display,
        sections=result.sections,
        section_details=result.section_details,
        materials_summary=result.materials,
        material_details=(
            [m.model_dump() for m in result.material_details]
            if result.material_details else None
        ),
        supplements=(
            [s.model_dump() for s in result.supplements]
            if result.supplements else None
        ),
        subtotal=result.subtotal,
        op_amount=result.op_amount,
        contingency_amount=result.contingency_amount,
        supplements_total=result.supplements_total,
        grand_total=result.grand_total,
        storage_sf=result.storage_sf,
        total_hours=result.total_hours,
        total_items=result.total_items,
        room_summaries=(
            [s.model_dump() for s in result.room_summaries]
            if result.room_summaries else None
        ),
        special_items=getattr(
            request, 'special_items', []
        ),
        custom_special_items=(
            [s.model_dump() for s in getattr(
                request, 'custom_special_items', []
            )]
        ),
    )
    if existing is None:
        calc = PackCalculation(created_by_id=user_id, **values)
        db.add(calc)
    else:
        calc = existing
        for field, value in values.items():
            setattr(calc, field, value)
        # The amounts changed, so whatever was approved has to be looked at again
        calc.status = PackEstimateStatus.DRAFT
        calc.updated_by_id = user_id
    db.commit()
    db.refresh(calc)

    # Save rooms and items for Photo AI mode
    if mode == PackEstimateMode.PHOTO_AI and hasattr(request, 'rooms'):
        try:
            for room_input in request.rooms:
                floor_str = (
                    room_input.floor.value
                    if hasattr(room_input.floor, 'value')
                    else str(room_input.floor)
                )
                density_str = (
                    room_input.density.value
                    if hasattr(room_input.density, 'value')
                    else str(room_input.density)
                )
                contam_str = (
                    room_input.contamination.value
                    if hasattr(room_input.contamination, 'value')
                    else str(room_input.contamination)
                )
                pack_room = PackRoom(
                    calculation_id=calc.id,
                    room_name=getattr(room_input, 'room_name', 'Room'),
                    floor_level=_FLOOR_DB.get(floor_str, 'MAIN_LEVEL'),
                    preset_key=getattr(room_input, 'preset_id', None),
                    density=_DENSITY_DB.get(density_str, 'normal'),
                    contamination=_CONTAMINATION_DB.get(contam_str, 'clean'),
                    input_method='IMAGE',
                    photos=packing_photos.saved_room_photos(db, room_input.photo_ids),
                )
                db.add(pack_room)
                db.flush()

                for item in getattr(room_input, 'items', []):
                    pack_item = PackItem(
                        room_id=pack_room.id,
                        item_name=item.name,
                        item_category=item.category,
                        quantity=item.quantity,
                        size_category=item.size,
                        estimated_weight_lb=WEIGHT_CLASS_LB.get(item.weight),
                        detected_by='AI_VISION',
                        fragile=item.is_fragile,
                        is_high_value=item.is_high_value,
                        requires_disassembly=getattr(item, 'needs_disassembly', False),
                        packing_method=getattr(item, 'packing_method', None),
                        required_materials=getattr(item, 'required_materials', None),
                        base_labor_hours=getattr(item, 'base_labor_hours', None),
                        per_unit_labor_hours=getattr(item, 'per_unit_labor_hours', None),
                        estimated_labor_hours=getattr(item, 'estimated_labor_hours', None),
                        estimator_flags=flags_for_storage(item.estimator_flags, item.uncertain_fields),
                        special_notes=getattr(item, 'special_instructions', None),
                    )
                    db.add(pack_item)

            db.commit()
        except Exception as e:
            logger.error(f"Failed to save rooms/items: {e}", exc_info=True)
            try:
                db.rollback()
            except Exception:
                pass

    # Photos the estimate no longer has, unless another one uses them
    if old_photo_ids:
        try:
            packing_photos.delete_unused_room_photos(db, old_photo_ids)
        except Exception as e:
            logger.warning(f"Failed to remove the old photos of estimate {calc.id}: {e}")
            db.rollback()

    return calc


def _calc_to_summary(calc: PackCalculation) -> dict:
    """Convert calculation to summary dict."""
    client_name = None
    if calc.client:
        client_name = calc.client.display_name
    company_name = None
    if calc.company:
        company_name = calc.company.name

    return {
        "id": str(calc.id),
        "calculation_name": calc.calculation_name,
        "project_address": calc.project_address,
        "client_id": (
            str(calc.client_id)
            if calc.client_id else None
        ),
        "client_name": client_name,
        "company_id": (
            str(calc.company_id)
            if calc.company_id else None
        ),
        "company_name": company_name,
        "mode": (
            calc.estimate_mode.value
            if calc.estimate_mode else None
        ),
        "status": (
            calc.status.value
            if calc.status else None
        ),
        "total_rooms": count_rooms(
            [(s.get("floor"), s.get("room_name")) for s in calc.room_summaries or []],
            same_name_is_one=calc.estimate_mode == PackEstimateMode.PHOTO_AI,
        ),
        "total_items": calc.total_items,
        "total_hours": calc.total_hours,
        "grand_total": calc.grand_total,
        "created_at": (
            calc.created_at.isoformat()
            if calc.created_at else None
        ),
    }


def _json_list(value) -> Optional[list]:
    """A JSON column read with raw SQL: Postgres parses it, SQLite hands back text."""
    return json.loads(value) if isinstance(value, str) else value


def _calc_to_detail(calc: PackCalculation, db=None) -> dict:
    """Convert calculation to detail dict."""
    base = _calc_to_summary(calc)
    base.update({
        "notes": calc.notes,
        "crew_size": calc.crew_size,
        "region": calc.region,
        "staging_type": calc.staging_type,
        "include_packback": calc.include_packback,
        "storage_months": calc.storage_months,
        "include_op": calc.include_op,
        "op_rate": calc.op_rate,
        "include_contingency": calc.include_contingency,
        "contingency_rate": calc.contingency_rate,
        "material_display": calc.material_display or "itemized",
        "sections": calc.sections,
        "section_details": calc.section_details,
        "materials": calc.materials_summary,
        "material_details": calc.material_details,
        "supplements": calc.supplements,
        "subtotal": calc.subtotal,
        "op_amount": calc.op_amount,
        "contingency_amount": calc.contingency_amount,
        "supplements_total": calc.supplements_total,
        "storage_sf": calc.storage_sf,
        "special_items": calc.special_items,
        "custom_special_items": calc.custom_special_items,
        "room_summaries": calc.room_summaries,
        "claim_id": (
            str(calc.claim_id)
            if calc.claim_id else None
        ),
    })

    # Include rooms with detected items (Photo AI)
    if db:
        try:
            from sqlalchemy import text
            calc_id_str = str(calc.id)
            room_rows = db.execute(text(
                "SELECT id, room_name, floor_level, density, "
                "contamination, preset_key, photos "
                "FROM pack_rooms WHERE calculation_id = :cid "
                "ORDER BY created_at"
            ), {"cid": calc_id_str}).fetchall()

            if room_rows:
                rooms_data = []
                for rr in room_rows:
                    room_id = str(rr[0])
                    item_rows = db.execute(text(
                        "SELECT item_name, item_category, "
                        "quantity, fragile, is_high_value, "
                        "requires_disassembly, packing_method, "
                        "required_materials, base_labor_hours, "
                        "per_unit_labor_hours, "
                        "estimated_labor_hours, "
                        "estimator_flags, special_notes, "
                        "size_category, estimated_weight_lb "
                        "FROM pack_items "
                        "WHERE room_id = :rid "
                        "ORDER BY created_at"
                    ), {"rid": room_id}).fetchall()

                    items_data = []
                    for ir in item_rows:
                        flags, uncertain_fields = flags_from_storage(_json_list(ir[11]))
                        # The older pack calculator wrote its own values here
                        size = ir[13] if ir[13] in SIZES else None
                        weight = weight_class_from_lb(ir[14])
                        is_fragile = bool(ir[3])
                        is_high_value = bool(ir[4])
                        items_data.append({
                            "name": ir[0],
                            "category": ir[1],
                            "quantity": ir[2] or 1,
                            "is_fragile": is_fragile,
                            "is_high_value": is_high_value,
                            "needs_disassembly": bool(ir[5]),
                            "size": size,
                            "weight": weight,
                            "packing_method": ir[6],
                            # A method that isn't what the item would get on its
                            # own was chosen by hand, and stays when recalculated
                            "packing_locked": (
                                ir[6] in METHODS
                                and bool(size and weight)
                                and ir[6] != default_method(
                                    ir[0], ir[1], size, weight, is_fragile, is_high_value,
                                )
                            ),
                            "required_materials": _json_list(ir[7]),
                            "base_labor_hours": ir[8],
                            "per_unit_labor_hours": ir[9],
                            "quantity_exponent": quantity_exponent(ir[6], size),
                            "estimated_labor_hours": ir[10],
                            "estimator_flags": flags,
                            "uncertain_fields": uncertain_fields,
                            "special_instructions": ir[12],
                        })
                    rooms_data.append({
                        "room_name": rr[1],
                        "floor": _FLOOR_FROM_DB.get(rr[2], "1st"),
                        "density": rr[3],
                        "contamination": rr[4],
                        "preset_key": rr[5],
                        "photos": _json_list(rr[6]) or [],
                        "items": items_data,
                    })
                base["rooms"] = rooms_data
        except Exception as e:
            logger.warning(f"Failed to load rooms: {e}")

    return base
