"""
Water Mitigation Scope of Work API

REST API endpoints for scope locations, scope items,
and debris calculation.
"""

from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status, Query
from sqlalchemy.orm import Session

from app.core.database_factory import get_db
from app.domains.auth.company_scope import require_document, sees_everything
from app.domains.auth.dependencies import get_current_user
from app.domains.staff.models import Staff
from app.domains.water_mitigation.job_access import (
    job_access,
    require_job,
    require_job_row,
    require_scope_item,
    require_scope_location,
)
from app.domains.water_mitigation.models import WMInvoiceItemConfig, WMScopeInvoice
from app.domains.water_mitigation.scope_service import ScopeService
from app.domains.water_mitigation.schemas import (
    # Location schemas
    ScopeLocationCreate,
    ScopeLocationUpdate,
    ScopeLocationResponse,
    ScopeLocationListResponse,
    # Item schemas
    ScopeItemCreate,
    ScopeItemUpdate,
    ScopeItemResponse,
    # Debris schemas
    WMDebrisCalculationResponse,
    CalculateDebrisRequest,
    CalculateDebrisResponse,
    CategoryBreakdown,
    DumpsterRecommendation,
    DebrisItemDetail,
    # Formula
    CalculateFormulaRequest,
    CalculateFormulaResponse,
    # Invoice schemas
    GenerateInvoiceRequest,
    GenerateInvoiceResponse,
    JobInvoiceHistoryResponse,
    WMScopeInvoiceResponse,
    ScopeItemInvoiceStatusResponse,
    # Constants
    STANDARD_SCOPE_ITEMS,
)

router = APIRouter(prefix="/scope", tags=["Water Mitigation - Scope of Work"])


# 404 unless the row in the path is on a job the staff member may see
def _require_location(
    location_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    require_scope_location(db, current_user, location_id)


def _require_item(
    item_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    require_scope_item(db, current_user, item_id)


def _require_invoice_config(
    config_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    require_job_row(db, current_user, WMInvoiceItemConfig, config_id, "Invoice item config")


def _require_invoice(
    invoice_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    # invoice_id is the Invoice; its WM scope invoice row carries the job
    require_job_row(
        db, current_user, WMScopeInvoice, invoice_id, "Invoice", id_attr='invoice_id'
    )


_job_access = Depends(job_access)
_location_access = Depends(_require_location)
_item_access = Depends(_require_item)
_invoice_config_access = Depends(_require_invoice_config)
_invoice_access = Depends(_require_invoice)


# =============================================================================
# Scope Location Endpoints
# =============================================================================

@router.get(
    "/jobs/{job_id}/locations",
    dependencies=[_job_access],
    response_model=ScopeLocationListResponse,
    summary="Get all scope locations for a job"
)
def get_locations_for_job(
    job_id: UUID,
    include_items: bool = Query(True, description="Include scope items"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get all scope locations for a job"""
    service = ScopeService(db)
    locations = service.get_locations_for_job(job_id, include_items)

    return ScopeLocationListResponse(
        items=[ScopeLocationResponse.from_orm(loc) for loc in locations],
        total=len(locations)
    )


@router.get(
    "/locations/{location_id}",
    dependencies=[_location_access],
    response_model=ScopeLocationResponse,
    summary="Get a scope location by ID"
)
def get_location(
    location_id: UUID,
    include_items: bool = Query(True, description="Include scope items"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get a scope location by ID"""
    service = ScopeService(db)
    location = service.get_location(location_id, include_items)

    if not location:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Location not found"
        )

    return ScopeLocationResponse.from_orm(location)


@router.post(
    "/locations",
    response_model=ScopeLocationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new scope location"
)
def create_location(
    data: ScopeLocationCreate,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Create a new scope location.

    By default, standard scope items (Floor Protection, Content Protection,
    Containment, Air Mover, Dehumidifier, Air Scrubber) are automatically
    added to the location. Set auto_add_standard_items=false to create
    an empty location.
    """
    require_job(db, current_user, data.job_id)
    service = ScopeService(db)
    location = service.create_location(data)
    db.commit()
    # Re-fetch location with items to ensure relationships are loaded
    location = service.get_location(location.id, include_items=True)
    return ScopeLocationResponse.from_orm(location)


@router.put(
    "/locations/{location_id}",
    dependencies=[_location_access],
    response_model=ScopeLocationResponse,
    summary="Update a scope location"
)
def update_location(
    location_id: UUID,
    data: ScopeLocationUpdate,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Update a scope location"""
    service = ScopeService(db)
    try:
        location = service.update_location(location_id, data)
        db.commit()
        db.refresh(location)
        return ScopeLocationResponse.from_orm(location)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )


@router.delete(
    "/jobs/{job_id}/all",
    dependencies=[_job_access],
    status_code=status.HTTP_200_OK,
    summary="Delete all scope locations and items for a job"
)
def delete_all_scope(
    job_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Delete all scope locations (and cascade-delete all items) for a job."""
    service = ScopeService(db)
    locations = service.get_locations_for_job(job_id, include_items=False)
    count = len(locations)
    for loc in locations:
        service.delete_location(loc.id)
    db.commit()
    return {"deleted_locations": count, "job_id": str(job_id)}


@router.delete(
    "/locations/{location_id}",
    dependencies=[_location_access],
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a scope location"
)
def delete_location(
    location_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Delete a scope location and all its items"""
    service = ScopeService(db)
    try:
        service.delete_location(location_id)
        db.commit()
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )


# =============================================================================
# Scope Item Endpoints
# =============================================================================

@router.get(
    "/locations/{location_id}/items",
    dependencies=[_location_access],
    response_model=List[ScopeItemResponse],
    summary="Get all scope items for a location"
)
def get_items_for_location(
    location_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get all scope items for a location"""
    service = ScopeService(db)
    items = service.get_items_for_location(location_id)
    return [ScopeItemResponse.from_orm(item) for item in items]


@router.get(
    "/items/{item_id}",
    dependencies=[_item_access],
    response_model=ScopeItemResponse,
    summary="Get a scope item by ID"
)
def get_item(
    item_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get a scope item by ID"""
    service = ScopeService(db)
    item = service.get_item(item_id)

    if not item:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Item not found"
        )

    return ScopeItemResponse.from_orm(item)


@router.post(
    "/items",
    response_model=ScopeItemResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new scope item"
)
def create_item(
    data: ScopeItemCreate,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Create a new scope item"""
    require_scope_location(db, current_user, data.location_id)
    service = ScopeService(db)
    try:
        item = service.create_item(data)
        db.commit()
        # Refresh to get relationships
        item = service.get_item(item.id)
        return ScopeItemResponse.from_orm(item)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )


@router.put(
    "/items/{item_id}",
    dependencies=[_item_access],
    response_model=ScopeItemResponse,
    summary="Update a scope item"
)
def update_item(
    item_id: UUID,
    data: ScopeItemUpdate,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Update a scope item"""
    service = ScopeService(db)
    try:
        item = service.update_item(item_id, data)
        db.commit()
        # Refresh to get relationships
        item = service.get_item(item.id)
        return ScopeItemResponse.from_orm(item)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )


@router.delete(
    "/items/{item_id}",
    dependencies=[_item_access],
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a scope item"
)
def delete_item(
    item_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Delete a scope item"""
    service = ScopeService(db)
    try:
        service.delete_item(item_id)
        db.commit()
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )


@router.post(
    "/locations/{location_id}/add-standard-items",
    dependencies=[_location_access],
    response_model=List[ScopeItemResponse],
    summary="Add standard scope items to a location"
)
def add_standard_items(
    location_id: UUID,
    include_items: Optional[List[str]] = Query(
        None, description="List of item names to include (all if not specified)"
    ),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Add standard scope items to a location"""
    service = ScopeService(db)
    try:
        items = service.add_standard_items_to_location(location_id, include_items)
        db.commit()
        return [ScopeItemResponse.from_orm(item) for item in items]
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )


@router.get(
    "/standard-items",
    summary="Get list of standard scope items"
)
def get_standard_items():
    """Get list of predefined standard scope items"""
    return STANDARD_SCOPE_ITEMS


# =============================================================================
# Debris Calculation Endpoints
# =============================================================================

@router.post(
    "/jobs/{job_id}/calculate-debris",
    dependencies=[_job_access],
    response_model=CalculateDebrisResponse,
    summary="Calculate debris weight for a job"
)
def calculate_debris(
    job_id: UUID,
    request: CalculateDebrisRequest = CalculateDebrisRequest(),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Calculate debris weight for all demolition items in a job.

    Uses material weights from the admin material management system.
    Items without material mappings will have 0 weight and generate warnings.
    """
    service = ScopeService(db)
    calculation_data, warnings = service.calculate_debris_for_job(
        job_id,
        save_result=request.save_result,
        user_id=current_user.id
    )

    # Build response
    if not calculation_data.get("item_details"):
        return CalculateDebrisResponse(
            success=True,
            calculation=None,
            message="No demolition items found for debris calculation",
            warnings=warnings
        )

    # Get saved calculation if we saved it
    saved_calc = None
    if request.save_result:
        saved_calc = service.get_debris_calculation(job_id)

    # Build calculation response
    calc_response = WMDebrisCalculationResponse(
        id=saved_calc.id if saved_calc else job_id,  # Use job_id if not saved
        job_id=job_id,
        total_weight_lb=calculation_data["total_weight_lb"],
        total_weight_ton=calculation_data["total_weight_ton"],
        bag_count=calculation_data.get("bag_count"),  # Include bag count in response
        category_breakdown=[
            CategoryBreakdown(**cb)
            for cb in calculation_data["category_breakdown"]
        ],
        dumpster_recommendation=(
            DumpsterRecommendation(**calculation_data["dumpster_recommendation"])
            if calculation_data.get("dumpster_recommendation")
            else None
        ),
        item_details=[
            DebrisItemDetail(**item)
            for item in calculation_data["item_details"]
        ],
        calculated_at=calculation_data["calculated_at"],
        calculated_by_id=current_user.id
    )

    return CalculateDebrisResponse(
        success=True,
        calculation=calc_response,
        message=f"Calculated debris for {len(calculation_data['item_details'])} items",
        warnings=warnings
    )


@router.get(
    "/jobs/{job_id}/debris-calculation",
    dependencies=[_job_access],
    response_model=Optional[WMDebrisCalculationResponse],
    summary="Get saved debris calculation for a job"
)
def get_debris_calculation(
    job_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get saved debris calculation for a job"""
    service = ScopeService(db)
    calc = service.get_debris_calculation(job_id)

    if not calc:
        return None

    # Parse JSON fields
    category_breakdown = calc.category_breakdown or []
    dumpster_rec = calc.dumpster_recommendation
    item_details = calc.item_details or []

    return WMDebrisCalculationResponse(
        id=calc.id,
        job_id=calc.job_id,
        total_weight_lb=float(calc.total_weight_lb or 0),
        total_weight_ton=float(calc.total_weight_ton or 0),
        bag_count=calc.bag_count,  # Include bag count in response
        category_breakdown=[
            CategoryBreakdown(**cb) if isinstance(cb, dict) else cb
            for cb in category_breakdown
        ],
        dumpster_recommendation=(
            DumpsterRecommendation(**dumpster_rec)
            if dumpster_rec
            else None
        ),
        item_details=[
            DebrisItemDetail(**item) if isinstance(item, dict) else item
            for item in item_details
        ],
        calculated_at=calc.calculated_at,
        calculated_by_id=calc.calculated_by_id
    )


# =============================================================================
# Utility Endpoints
# =============================================================================

@router.post(
    "/calculate-formula",
    response_model=CalculateFormulaResponse,
    summary="Calculate a mathematical formula"
)
def calculate_formula(
    request: CalculateFormulaRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Calculate a mathematical formula.

    Supports: +, -, *, /, parentheses, and decimal numbers.
    Example: "10*12+5*8" = 160
    """
    service = ScopeService(db)
    success, result, error = service.calculate_formula(request.formula)

    return CalculateFormulaResponse(
        success=success,
        formula=request.formula,
        result=result,
        error=error
    )


# =============================================================================
# Scope Invoice Endpoints
# =============================================================================

@router.post(
    "/jobs/{job_id}/generate-invoice",
    dependencies=[_job_access],
    response_model=GenerateInvoiceResponse,
    summary="Generate an invoice from scope items"
)
def generate_invoice(
    job_id: UUID,
    request: GenerateInvoiceRequest,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Generate an invoice from scope items.

    Uses the specified template to look up pricing for each scope item.
    Creates invoice items and links them to scope items for traceability.
    """
    from app.domains.water_mitigation.scope_invoice_service import ScopeInvoiceService

    # Validate job_id matches request
    if request.job_id != job_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Job ID in URL must match job_id in request"
        )

    service = ScopeInvoiceService(db)

    try:
        result, warnings = service.generate_invoice_from_scope(
            job_id=job_id,
            template_id=request.template_id,
            user_id=current_user.id,
            billing_company_id=request.billing_company_id,
            invoice_date=request.invoice_date,
            scope_item_ids=request.scope_item_ids,
            notes=request.notes,
            holiday_premium=request.holiday_premium,
        )

        return GenerateInvoiceResponse(
            success=True,
            message=f"Invoice generated successfully with {result['items_invoiced']} items",
            invoice_id=result["invoice_id"],
            invoice_number=result["invoice_number"],
            scope_invoice_id=result["scope_invoice_id"],
            items_invoiced=result["items_invoiced"],
            total_amount=result["total_amount"],
            warnings=warnings,
        )

    except ValueError as e:
        return GenerateInvoiceResponse(
            success=False,
            message=str(e),
            warnings=[],
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to generate invoice: {str(e)}"
        )


@router.get(
    "/jobs/{job_id}/invoice-history",
    dependencies=[_job_access],
    response_model=JobInvoiceHistoryResponse,
    summary="Get invoice history for a job"
)
def get_invoice_history(
    job_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get all invoices generated for a job"""
    from app.domains.water_mitigation.scope_invoice_service import ScopeInvoiceService

    service = ScopeInvoiceService(db)
    result = service.get_job_invoice_history(job_id)

    return JobInvoiceHistoryResponse(
        invoices=[WMScopeInvoiceResponse(**inv) for inv in result["invoices"]],
        total_invoiced=result["total_invoiced"],
        invoice_count=result["invoice_count"],
    )


@router.get(
    "/jobs/{job_id}/scope-items/invoice-status",
    dependencies=[_job_access],
    response_model=List[ScopeItemInvoiceStatusResponse],
    summary="Get invoice status for all scope items"
)
def get_scope_items_invoice_status(
    job_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get invoice status for all scope items in a job"""
    from app.domains.water_mitigation.scope_invoice_service import ScopeInvoiceService

    service = ScopeInvoiceService(db)
    items = service.get_scope_item_invoice_status(job_id)

    return [ScopeItemInvoiceStatusResponse(**item) for item in items]


@router.get(
    "/jobs/{job_id}/uninvoiced-count",
    dependencies=[_job_access],
    summary="Get count of uninvoiced scope items"
)
def get_uninvoiced_count(
    job_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Get the count of scope items that have not been invoiced"""
    from app.domains.water_mitigation.scope_invoice_service import ScopeInvoiceService

    service = ScopeInvoiceService(db)
    count = service.get_uninvoiced_items_count(job_id)

    return {"uninvoiced_count": count}


# =============================================================================
# Invoice Item Configuration Endpoints
# =============================================================================

@router.get(
    "/jobs/{job_id}/invoice-configs",
    dependencies=[_job_access],
    summary="Get all invoice item configurations for a job"
)
def get_invoice_item_configs(
    job_id: UUID,
    include_calculated: bool = Query(True, description="Include calculated values based on mitigation period"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Get all invoice item configurations for a job.
    If include_calculated=True, calculates quantity based on mitigation period for per_day items.
    """
    from app.domains.water_mitigation.invoice_config_service import InvoiceConfigService

    service = InvoiceConfigService(db)
    configs = service.get_invoice_item_configs(job_id, include_calculated)

    return {
        "items": configs,
        "total": len(configs)
    }


@router.post(
    "/jobs/{job_id}/invoice-configs",
    dependencies=[_job_access],
    status_code=status.HTTP_201_CREATED,
    summary="Create invoice item configuration"
)
def create_invoice_item_config(
    job_id: UUID,
    config_data: dict,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Create a new invoice item configuration"""
    from app.domains.water_mitigation.invoice_config_service import InvoiceConfigService
    from app.domains.water_mitigation.schemas import InvoiceItemConfigCreate

    # Add job_id to config data
    config_data["job_id"] = str(job_id)
    config = InvoiceItemConfigCreate(**config_data)

    service = InvoiceConfigService(db)
    result = service.create_invoice_item_config(config)

    return result


@router.post(
    "/jobs/{job_id}/invoice-configs/bulk",
    dependencies=[_job_access],
    status_code=status.HTTP_201_CREATED,
    summary="Bulk create invoice item configurations"
)
def bulk_create_invoice_item_configs(
    job_id: UUID,
    configs: List[dict],
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Bulk create invoice item configurations for a job"""
    from app.domains.water_mitigation.invoice_config_service import InvoiceConfigService
    from app.domains.water_mitigation.schemas import InvoiceItemConfigCreate

    service = InvoiceConfigService(db)
    results = []

    for config_data in configs:
        config_data["job_id"] = str(job_id)
        config = InvoiceItemConfigCreate(**config_data)
        result = service.create_invoice_item_config(config)
        results.append(result)

    return {
        "created": len(results),
        "items": results
    }


@router.put(
    "/invoice-configs/{config_id}",
    dependencies=[_invoice_config_access],
    summary="Update invoice item configuration"
)
def update_invoice_item_config(
    config_id: UUID,
    config_data: dict,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Update an invoice item configuration"""
    from app.domains.water_mitigation.invoice_config_service import InvoiceConfigService
    from app.domains.water_mitigation.schemas import InvoiceItemConfigUpdate

    update_data = InvoiceItemConfigUpdate(**config_data)

    service = InvoiceConfigService(db)
    result = service.update_invoice_item_config(config_id, update_data)

    if not result:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Invoice item config not found: {config_id}"
        )

    return result


@router.delete(
    "/invoice-configs/{config_id}",
    dependencies=[_invoice_config_access],
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete invoice item configuration"
)
def delete_invoice_item_config(
    config_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """Delete an invoice item configuration"""
    from app.domains.water_mitigation.invoice_config_service import InvoiceConfigService

    service = InvoiceConfigService(db)
    success = service.delete_invoice_item_config(config_id)

    if not success:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Invoice item config not found: {config_id}"
        )


@router.post(
    "/jobs/{job_id}/invoice-configs/auto-generate",
    dependencies=[_job_access],
    summary="Auto-generate invoice item configurations from scope items"
)
def auto_generate_invoice_configs(
    job_id: UUID,
    template_id: UUID = Query(..., description="Line item template to use for matching"),
    overwrite: bool = Query(False, description="Overwrite existing configurations"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Auto-generate invoice item configurations based on scope items.

    This will:
    1. Get all scope items for the job
    2. Try to match each scope item to a line item in the template
    3. Auto-detect equipment items and set quantity_calc_type to 'per_day'
    4. Create configurations for matched items
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    result = service.auto_generate_invoice_configs(
        job_id, template_id, overwrite
    )

    return result


@router.post(
    "/jobs/{job_id}/preview-invoice",
    dependencies=[_job_access],
    summary="Preview invoice generation"
)
def preview_invoice(
    job_id: UUID,
    template_id: UUID = Query(..., description="Line item template ID"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Preview invoice generation without actually creating the invoice.

    Returns calculated line items with quantities based on:
    - Fixed quantities from scope items
    - Per-day calculations based on mitigation period
    - Mapped rates from line item template
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    preview = service.preview_invoice(job_id, template_id)

    return preview


@router.post(
    "/jobs/{job_id}/reset-invoice-status",
    dependencies=[_job_access],
    summary="Reset scope items invoiced status"
)
def reset_scope_items_invoice_status(
    job_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Reset all scope items' invoiced status for a job.

    Use this when:
    - An invoice was deleted outside of WM flow
    - Need to re-invoice scope items
    - Fixing inconsistent invoice status
    """
    from app.domains.water_mitigation.scope_invoice_service import (
        ScopeInvoiceService
    )

    service = ScopeInvoiceService(db)
    result = service.reset_scope_items_for_job(job_id)

    return result


@router.delete(
    "/invoices/{invoice_id}",
    dependencies=[_invoice_access],
    summary="Delete WM invoice and reset scope items"
)
def delete_wm_invoice(
    invoice_id: UUID,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Delete a Water Mitigation invoice and reset scope items' invoiced status.

    This ensures scope items can be re-invoiced after deletion.
    """
    from app.domains.water_mitigation.scope_invoice_service import (
        ScopeInvoiceService
    )

    service = ScopeInvoiceService(db)
    result = service.delete_invoice_and_reset_scope(invoice_id)

    if not result.get("success"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=result.get("message", "Failed to delete invoice")
        )

    return result


# =============================================================================
# Standard Scope Item Mapping Endpoints (New Approach)
# =============================================================================

@router.get(
    "/standard-item-mappings",
    summary="Get all standard scope item invoice mappings"
)
def get_standard_scope_item_mappings(
    company_id: Optional[UUID] = Query(None, description="Filter by company (includes system-wide items)"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Get all Standard Scope Items with their invoice line item mappings.

    This is the recommended approach for invoice configuration:
    - Configure mappings once at the standard item level
    - All jobs using these items will inherit the mappings
    - No duplicate configuration needed per scope item

    Returns:
    - List of standard items with their line item mappings
    - Items without mappings (unmapped) are also included
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    mappings = service.get_standard_scope_item_mappings(company_id)

    return {
        "items": mappings,
        "total": len(mappings),
        "mapped_count": len([m for m in mappings if m["has_mapping"]]),
        "unmapped_count": len([m for m in mappings if not m["has_mapping"]]),
    }


@router.put(
    "/standard-item-mappings/{standard_item_id}",
    summary="Update standard scope item invoice mapping"
)
def update_standard_scope_item_mapping(
    standard_item_id: UUID,
    mapping_data: dict,
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Update invoice mapping for a Standard Scope Item.

    This configures how this scope item type maps to invoice line items.
    The mapping will be used for all jobs that use this standard item.

    Fields:
    - line_item_id: Reference to an existing line item
    - custom_line_item_name: Custom name (when not using existing line item)
    - custom_line_item_rate: Custom rate (when not using existing line item)
    - quantity_calc_type: 'fixed', 'per_day', or 'per_day_capped'
    - max_days: Maximum days for per_day_capped calculation
    - default_invoice_note: Note to include in invoice line item
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    result = service.update_standard_scope_item_mapping(
        standard_item_id=standard_item_id,
        line_item_id=mapping_data.get("line_item_id"),
        custom_line_item_name=mapping_data.get("custom_line_item_name"),
        custom_line_item_rate=mapping_data.get("custom_line_item_rate"),
        quantity_calc_type=mapping_data.get("quantity_calc_type"),
        max_days=mapping_data.get("max_days"),
        default_invoice_note=mapping_data.get("default_invoice_note"),
    )

    if not result:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Standard scope item not found: {standard_item_id}"
        )

    return result


@router.post(
    "/jobs/{job_id}/preview-invoice-from-mappings",
    dependencies=[_job_access],
    summary="Preview invoice using standard scope item mappings"
)
def preview_invoice_from_standard_mappings(
    job_id: UUID,
    company_id: Optional[UUID] = Query(None, description="Company ID for company-specific mappings"),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Preview invoice generation using Standard Scope Item mappings.

    This is the NEW recommended approach:
    1. Aggregates quantities per item type across all locations
    2. Uses pre-configured mappings from Standard Scope Items
    3. No duplicate configurations needed

    Benefits:
    - No duplicate line item mapping per scope item
    - Consistent pricing across all jobs
    - Single point of configuration for each item type

    Returns:
    - Aggregated line items with calculated quantities
    - List of unmapped items that need configuration
    - Total and subtotal amounts
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    preview = service.generate_invoice_preview_from_standard_mappings(
        job_id, company_id
    )

    return preview


# =============================================================================
# General Conditions Template Management Endpoints
# =============================================================================

@router.get(
    "/general-conditions/status",
    summary="Get General Conditions template status"
)
def get_general_conditions_status(
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Get the status of the General Conditions template.

    Returns:
    - Whether the template exists
    - Number of line items in the template
    - List of items with their details
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    return service.get_general_conditions_template_status()


@router.post(
    "/general-conditions/seed",
    summary="Seed General Conditions template with line items"
)
def seed_general_conditions_template(
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user)
):
    """
    Seed the General Conditions template with necessary line items.

    This will:
    1. Create the General Conditions template if it doesn't exist
    2. Find matching line items (Emergency service call, Hand loading disposal, Equipment monitoring)
    3. Link them to the template

    Call this endpoint if General Conditions items are not appearing in invoices.
    """
    from app.domains.water_mitigation.invoice_config_service import (
        InvoiceConfigService
    )

    service = InvoiceConfigService(db)
    return service.seed_general_conditions_template()


# =============================================================================
# WM Invoice PDF Download (with WMDocument upsert)
# =============================================================================

@router.post(
    "/jobs/{job_id}/invoice-pdf/{invoice_id}",
    dependencies=[_job_access],
    summary="Download invoice PDF and save as WMDocument"
)
def download_invoice_pdf_with_document(
    job_id: UUID,
    invoice_id: UUID,
    template_variant: str = Query(
        "a", description="Template variant: a, b, c"
    ),
    db: Session = Depends(get_db),
    current_user: Staff = Depends(get_current_user),
):
    """Download invoice PDF and upsert it as a WMDocument.

    On re-download the existing Invoice WMDocument is replaced
    so only the latest version is kept.
    """
    import logging
    from pathlib import Path
    from fastapi.responses import Response
    from app.domains.invoice.service import InvoiceService
    from app.common.services.pdf_service import get_pdf_service
    from app.domains.water_mitigation.models import (
        WaterMitigationJob, WMDocument,
    )
    from app.domains.water_mitigation.document_repository import (
        WMDocumentRepository,
    )

    _logger = logging.getLogger(__name__)

    # The invoice must be this job's, or one the staff member may see anyway
    if not sees_everything(current_user):
        from app.domains.invoice.models import Invoice
        linked = db.query(WMScopeInvoice.id).filter(
            WMScopeInvoice.invoice_id == str(invoice_id),
            WMScopeInvoice.job_id == str(job_id),
        ).first()
        if linked is None:
            require_document(db, current_user, Invoice, invoice_id, "Invoice")

    # Validate job exists
    job = db.query(WaterMitigationJob).filter(
        WaterMitigationJob.id == job_id
    ).first()
    if not job:
        raise HTTPException(
            status_code=404, detail="Job not found"
        )

    # Get invoice data
    from app.core.database_factory import get_database
    database = get_database()
    inv_service = InvoiceService(database)
    invoice = inv_service.get_with_items(str(invoice_id))
    if not invoice:
        raise HTTPException(
            status_code=404, detail="Invoice not found"
        )

    # Ensure company info
    if invoice.get('company_id') and not invoice.get('company_name'):
        from app.domains.company.repository import get_company_repository
        company_repo = get_company_repository(db)
        company_info = company_repo.get_by_id(
            str(invoice['company_id'])
        )
        if company_info:
            invoice['company_name'] = company_info.get('name')
            invoice['company_address'] = company_info.get('address')
            invoice['company_city'] = company_info.get('city')
            invoice['company_state'] = company_info.get('state')
            invoice['company_zip'] = company_info.get('zipcode')
            invoice['company_phone'] = company_info.get('phone')
            invoice['company_email'] = company_info.get('email')
            invoice['company_logo'] = company_info.get('logo')

    # Build PDF data
    from collections import OrderedDict
    all_items = invoice.get('items', [])
    sorted_items = sorted(
        all_items, key=lambda x: x.get('sort_order', 0) or 0
    )
    items_by_section = OrderedDict()
    for item in sorted_items:
        section_name = item.get('primary_group') or 'Items'
        if section_name not in items_by_section:
            items_by_section[section_name] = []
        items_by_section[section_name].append({
            "name": item.get('name', ''),
            "description": item.get('description'),
            "note": item.get('note'),
            "quantity": item.get('quantity', 0),
            "unit": item.get('unit', ''),
            "rate": item.get('rate', 0),
            "amount": (
                item.get('quantity', 0) * item.get('rate', 0)
            ),
        })

    sections = []
    for sec_name, sec_items in items_by_section.items():
        subtotal = sum(i['amount'] for i in sec_items)
        sections.append({
            "title": sec_name,
            "items": sec_items,
            "subtotal": subtotal,
        })

    pdf_data = {
        "invoice_number": invoice.get('invoice_number', ''),
        "date": str(
            invoice.get('invoice_date', invoice.get('date', ''))
        ),
        "due_date": str(invoice.get('due_date', '')),
        "revised_date": invoice.get('revised_date'),
        "company": {
            "name": invoice.get('company_name', ''),
            "address": invoice.get('company_address', ''),
            "city": invoice.get('company_city', ''),
            "state": invoice.get('company_state', ''),
            "zip": invoice.get('company_zip', ''),
            "phone": invoice.get('company_phone', ''),
            "email": invoice.get('company_email', ''),
            "logo": None,
        },
        "client": {
            "name": invoice.get('client_name', ''),
            "address": invoice.get('client_address', ''),
            "city": invoice.get('client_city', ''),
            "state": invoice.get('client_state', ''),
            "zip": invoice.get(
                'client_zipcode', invoice.get('client_zip', '')
            ),
        },
        "items": all_items,
        "sections": sections,
        "subtotal": float(invoice.get('subtotal', 0) or 0),
        "adjustments": invoice.get('adjustments', []),
        "tax_amount": float(invoice.get('tax_amount', 0) or 0),
        "total": float(
            invoice.get('total_amount', 0) or 0
        ),
        "payments": invoice.get('payments', []),
        "deposit": invoice.get('deposit'),
        "summary_blocks": invoice.get('summary_blocks'),
        "balance_due": float(
            invoice.get(
                'balance_due',
                invoice.get('total_amount', 0)
            ) or 0
        ),
        "notes": invoice.get('notes', ''),
    }

    # Generate PDF
    import tempfile
    pdf_service = get_pdf_service()
    if not pdf_service:
        raise HTTPException(
            status_code=500, detail="PDF service not available"
        )

    with tempfile.NamedTemporaryFile(
        suffix='.pdf', delete=False
    ) as tmp:
        temp_path = tmp.name

    try:
        pdf_path = pdf_service.generate_invoice_pdf(
            pdf_data, temp_path,
            template_variant=template_variant,
        )
        pdf_bytes = Path(pdf_path).read_bytes()
    except Exception as e:
        _logger.error(f"Invoice PDF generation failed: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to generate PDF: {e}",
        )
    finally:
        try:
            Path(temp_path).unlink(missing_ok=True)
        except Exception:
            pass

    # --- Upsert WMDocument (replace this invoice's earlier PDF) ---
    try:
        address = (
            job.property_address or ""
        ).split(",")[0].strip()
        inv_num = invoice.get('invoice_number', 'invoice')
        filename = f"Invoice {inv_num} - {address}.pdf"

        # Upload to cloud storage
        from app.common.utils.storage_helpers import upload_bytes_to_storage
        storage_info = upload_bytes_to_storage(
            file_bytes=pdf_bytes,
            filename=filename,
            context="water-mitigation",
            context_id=str(job_id),
            category="documents",
        )

        # Upsert: deactivate only the PDFs saved of this same invoice. The
        # job's other invoices' PDFs and uploaded invoices stay.
        doc_repo = WMDocumentRepository(db)
        existing_docs = db.query(WMDocument).filter(
            WMDocument.job_id == str(job_id),
            WMDocument.invoice_id == str(invoice_id),
            WMDocument.is_active == True,
        ).all()

        if existing_docs:
            for old_doc in existing_docs:
                old_doc.is_active = False
                db.add(old_doc)
            _logger.info(
                f"Deactivated {len(existing_docs)} old PDF(s) of "
                f"invoice {invoice_id} for job {job_id}"
            )

        # Create new document
        doc_repo.create({
            "job_id": str(job_id),
            "invoice_id": str(invoice_id),
            "document_type": "Invoice",
            "filename": filename,
            "file_path": storage_info["file_path"],
            "file_size": storage_info["file_size"],
            "mime_type": "application/pdf",
            "title": f"Invoice {inv_num}",
            "storage_provider": storage_info["storage_provider"],
            "storage_file_id": storage_info["storage_file_id"],
            "is_active": True,
            "generated_by_id": (
                str(current_user.id) if current_user else None
            ),
        })
        _logger.info(
            f"Created Invoice WMDocument for job {job_id}"
        )
        db.commit()
    except Exception as doc_exc:
        _logger.warning(
            f"Failed to save invoice as WMDocument: {doc_exc}"
        )
        # Don't fail the download

    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Content-Length": str(len(pdf_bytes)),
    }
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers=headers,
    )
