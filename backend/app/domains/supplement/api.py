"""
Supplement domain API endpoints.
"""

import asyncio
import logging
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile

from app.domains.auth.company_scope import (
    claim_condition,
    require_claim,
    require_document,
    sees_everything,
)
from app.domains.auth.dependencies import get_current_staff
from app.domains.supplement.models import BidItemEstimate, SupplementFollowUp, SupplementRequest
from app.domains.supplement.pa_access import refuse_public_adjuster, require_may_change_bid_item
from app.domains.supplement.schemas import (
    BidItemEstimateCreate,
    BidItemEstimateResponse,
    BidItemEstimateUpdate,
    SupplementDashboardStats,
    SupplementFinalApproval,
    SupplementFollowUpCreate,
    SupplementFollowUpResponse,
    SupplementFollowUpUpdate,
    SupplementRequestCreate,
    SupplementRequestResponse,
    SupplementRequestUpdate,
    SupplementResultInput,
)
from app.core.database_factory import get_database
from app.core.database_factory import get_db_session as get_db

logger = logging.getLogger(__name__)

router = APIRouter()


def _get_service():
    from app.domains.supplement.service import SupplementService
    return SupplementService()


def _require_supplement(db, staff, supplement_id, label: str = "Supplement request") -> None:
    """404 unless the supplement is on a claim the staff member may see"""
    require_document(db, staff, SupplementRequest, supplement_id, label, company_attr=None)


def _require_on_supplement(db, staff, model, row_id, label: str) -> None:
    """404 unless a bid item / follow-up belongs to a supplement the staff
    member may see. Its own supplement decides, not the one in the URL."""
    if sees_everything(staff):
        return
    try:
        row_id = str(uuid.UUID(str(row_id)))
    except ValueError:
        raise HTTPException(status_code=404, detail=f"{label} not found")
    row = db.query(model.supplement_id).filter(model.id == row_id).first()
    _require_supplement(db, staff, row[0] if row else None, label)


def _require_negotiation(db, staff, negotiation_id) -> None:
    """404 unless the insurance estimate is on a claim the staff member may see"""
    from app.domains.client.models import ClaimNegotiation
    require_document(db, staff, ClaimNegotiation, negotiation_id, "Negotiation", company_attr=None)


# ============================================================
# Supplement Requests
# ============================================================

@router.get("/supplements", response_model=List[SupplementRequestResponse])
def list_supplements(
    status: Optional[str] = Query(None),
    claim_id: Optional[str] = Query(None),
    priority: Optional[str] = Query(None),
    request_type: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    service = _get_service()
    items, total = service.get_requests({
        "status": status,
        "claim_id": claim_id,
        "priority": priority,
        "request_type": request_type,
        "page": page,
        "page_size": page_size,
    }, scope=claim_condition(db, current_staff, SupplementRequest.claim_id))
    return items


@router.get("/supplements/stats", response_model=SupplementDashboardStats)
def get_supplement_stats(db=Depends(get_db), current_staff=Depends(get_current_staff)):
    service = _get_service()
    return service.get_dashboard_stats(
        claim_condition(db, current_staff, SupplementRequest.claim_id)
    )


@router.get("/supplements/pending-review")
def get_pending_review_supplements(db=Depends(get_db), current_staff=Depends(get_current_staff)):
    """Get supplements that need review (status=identified)"""
    service = _get_service()
    items = service.get_requests(
        {'status': 'identified', 'page_size': 50},
        scope=claim_condition(db, current_staff, SupplementRequest.claim_id),
    )
    if isinstance(items, tuple):
        return items[0]
    return items


@router.get("/supplements/by-claim/{claim_id}", response_model=List[SupplementRequestResponse])
def get_supplements_by_claim(claim_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    require_claim(db, current_staff, claim_id)
    service = _get_service()
    return service.get_by_claim(claim_id)


@router.get("/supplements/insurance-estimate/{claim_id}")
def get_latest_insurance_estimate(
    claim_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Get the latest insurance company estimate (ClaimNegotiation) for a claim.
    Also resolves a valid file_download_id for the PDF document.
    """
    require_claim(db, current_staff, claim_id)
    try:
        from app.domains.client.models import ClaimNegotiation
        from app.domains.file.models import File
        database = get_database()
        session = database.get_session()
        try:
            negotiation = (
                session.query(ClaimNegotiation)
                .filter(ClaimNegotiation.claim_id == claim_id)
                .order_by(ClaimNegotiation.revision_number.desc())
                .first()
            )
            if not negotiation:
                return None

            from decimal import Decimal
            result = {}
            for col in ClaimNegotiation.__table__.columns:
                val = getattr(negotiation, col.name)
                if hasattr(val, 'hex'):
                    val = str(val)
                elif isinstance(val, Decimal):
                    val = float(val)
                elif hasattr(val, 'isoformat'):
                    val = val.isoformat()
                elif isinstance(val, (int, float, str, bool, list, dict)) or val is None:
                    pass
                else:
                    val = str(val)
                result[col.name] = val

            # Resolve a valid file ID for download
            result['file_download_id'] = None
            doc_url = negotiation.document_url
            if doc_url:
                # 1) Try direct file ID lookup
                file_rec = session.query(File).filter(
                    File.id == doc_url, File.is_active == True
                ).first()
                if file_rec:
                    result['file_download_id'] = str(file_rec.id)
                else:
                    # 2) Fallback: find by context=negotiation + context_id=claim_id
                    file_rec = (
                        session.query(File)
                        .filter(
                            File.context == 'negotiation',
                            File.context_id == claim_id,
                            File.is_active == True,
                        )
                        .order_by(File.created_at.desc())
                        .first()
                    )
                    if file_rec:
                        result['file_download_id'] = str(file_rec.id)

            return result
        finally:
            session.close()
    except Exception as e:
        logger.error(f"Error fetching insurance estimate: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/supplements/insurance-estimates/{claim_id}")
def list_insurance_estimates(
    claim_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Get ALL insurance estimate versions (ClaimNegotiation) for a claim, ordered by revision_number desc."""
    require_claim(db, current_staff, claim_id)
    try:
        from app.domains.client.models import Claim, ClaimNegotiation
        from app.domains.file.models import File
        from decimal import Decimal
        database = get_database()
        session = database.get_session()
        try:
            # Fetch claim-level WM fields
            claim_wm = {}
            claim_obj = session.query(Claim).filter(
                Claim.id == claim_id
            ).first()
            if claim_obj:
                claim_wm = {
                    'claim_wm_cost_status': claim_obj.wm_cost_status,
                    'claim_wm_estimate_amount': float(
                        claim_obj.wm_estimate_amount or 0
                    ),
                }

            negotiations = (
                session.query(ClaimNegotiation)
                .filter(ClaimNegotiation.claim_id == claim_id)
                .order_by(ClaimNegotiation.revision_number.desc())
                .all()
            )

            # Batch-load file records: collect all document_urls first
            doc_urls = [neg.document_url for neg in negotiations if neg.document_url]
            file_map = {}
            if doc_urls:
                file_recs = session.query(File).filter(
                    File.id.in_(doc_urls), File.is_active == True
                ).all()
                file_map = {str(f.id): f for f in file_recs}

            # Single fallback query (runs once, not per-negotiation)
            fallback_file = None
            fallback_queried = False

            results = []
            healed = False
            for neg in negotiations:
                item = {}
                for col in ClaimNegotiation.__table__.columns:
                    val = getattr(neg, col.name)
                    if hasattr(val, 'hex'):
                        val = str(val)
                    elif isinstance(val, Decimal):
                        val = float(val)
                    elif hasattr(val, 'isoformat'):
                        val = val.isoformat()
                    elif isinstance(val, (int, float, str, bool, list, dict)) or val is None:
                        pass
                    else:
                        val = str(val)
                    item[col.name] = val

                # Resolve file download ID from batch-loaded map
                item['file_download_id'] = None
                doc_url = neg.document_url
                if doc_url and doc_url in file_map:
                    item['file_download_id'] = str(file_map[doc_url].id)

                # Fallback: lazy-load once for the entire claim
                if not item['file_download_id']:
                    if not fallback_queried:
                        fallback_queried = True
                        fallback_file = (
                            session.query(File)
                            .filter(
                                File.context == 'negotiation',
                                File.context_id == claim_id,
                                File.category == 'insurance_estimate',
                                File.is_active == True,
                            )
                            .order_by(File.created_at.desc())
                            .first()
                        )
                    if fallback_file:
                        item['file_download_id'] = str(fallback_file.id)
                        if not doc_url:
                            neg.document_url = str(fallback_file.id)
                            neg.document_name = fallback_file.original_name
                            healed = True

                results.append(item)

            # Persist auto-healed links only if changes were made
            if healed:
                try:
                    session.commit()
                except Exception:
                    session.rollback()

            # Attach claim-level WM info to each result
            for r in results:
                r.update(claim_wm)

            return results
        finally:
            session.close()
    except Exception as e:
        logger.error(f"Error listing insurance estimates: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/supplements/insurance-estimates/{claim_id}")
def upload_insurance_estimate(
    claim_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Upload a new insurance estimate version for a claim.

    Request body:
    - revision_type: str (initial | supplement | re_inspection | appraisal | final)
    - acv_amount: float (optional)
    - rcv_amount: float (optional)
    - depreciation_amount: float (optional)
    - deductible: float (optional)
    - date_received: str (optional, ISO date)
    - received_from: str (optional)
    - notes: str (optional)
    - file_id: str (optional, pre-uploaded file ID)
    """
    require_claim(db, current_staff, claim_id)
    try:
        from app.domains.client.service import ClaimNegotiationService
        service = ClaimNegotiationService()

        neg_data = {
            'claim_id': claim_id,
            'revision_type': data.get('revision_type', 'supplement'),
            'estimate_category': data.get('estimate_category'),
            'acv_amount': data.get('acv_amount', 0),
            'rcv_amount': data.get('rcv_amount', 0),
            'depreciation_amount': data.get('depreciation_amount', 0),
            'deductible': data.get('deductible', 0),
            'date_received': data.get('date_received'),
            'received_from': data.get('received_from'),
            'notes': data.get('notes'),
        }

        # Pass file_id if provided
        if data.get('file_id'):
            neg_data['file_id'] = data['file_id']

        # Pass sections_data from PDF extraction
        if data.get('sections_data'):
            neg_data['sections_data'] = data['sections_data']

        result = service.add_negotiation(neg_data)

        # Update claim's supplement-related info + auto-create follow-up
        try:
            database = get_database()
            with database.get_session() as session:
                from app.domains.client.models import Claim, ClaimActivity
                from datetime import datetime, timezone
                claim = session.query(Claim).filter(Claim.id == claim_id).first()
                if claim:
                    claim.insurance_estimate_received = True
                    if not claim.insurance_estimate_received_date:
                        claim.insurance_estimate_received_date = datetime.now(timezone.utc)

                    # Amounts for activity log and follow-up summary
                    rcv = float(neg_data.get('rcv_amount', 0))
                    acv = float(neg_data.get('acv_amount', 0))
                    depreciation = float(neg_data.get('depreciation_amount', 0))

                    # Log activity
                    session.add(ClaimActivity(
                        claim_id=claim_id,
                        activity_type="estimate_uploaded",
                        title=f"Insurance estimate uploaded (Rev #{result.get('revision_number', '?')} - {neg_data['revision_type']})",
                        description=(
                            f"RCV: ${rcv:,.2f}, "
                            f"ACV: ${acv:,.2f}"
                        ),
                        related_entity_type="negotiation",
                        related_entity_id=result.get('id'),
                    ))

                    # Auto-create payment follow-up tasks if missing
                    from app.domains.claim_followup.service import ClaimFollowUpService
                    followup_service = ClaimFollowUpService()
                    # Use existing task info as source (for assigned_to fields)
                    from app.domains.claim_followup.models import FollowUpTask as FollowUpTaskModel
                    existing_task = (
                        session.query(FollowUpTaskModel)
                        .filter(FollowUpTaskModel.claim_id == claim_id)
                        .order_by(FollowUpTaskModel.created_at.desc())
                        .first()
                    )
                    source_info = {}
                    if existing_task:
                        source_info = {
                            'assigned_to_name': existing_task.assigned_to_name,
                            'assigned_to_email': existing_task.assigned_to_email,
                            'assigned_to_phone': existing_task.assigned_to_phone,
                            'assigned_to_role': existing_task.assigned_to_role,
                        }

                    followup_service._auto_create_payment_task(
                        session, claim_id, source_info, 'payment_check',
                        title='Rebuild Payment',
                        description='Insurance estimate received. Awaiting confirmation that rebuild payment was received.',
                        needs_confirmation=True,
                    )
                    from app.domains.client.claim_paths import WM_SEPARATE_PAYMENT_STATUSES
                    if claim.wm_cost_status in WM_SEPARATE_PAYMENT_STATUSES:
                        followup_service._auto_create_payment_task(
                            session, claim_id, source_info, 'wm_payment_check',
                            title='WM Payment',
                            description='Water mitigation costs not included in rebuild estimate. Follow up for WM payment.',
                        )

                    # Auto-create supplement for review
                    estimate_data = {
                        'rcv_amount': rcv,
                        'acv_amount': acv,
                    }
                    followup_service._auto_create_supplement(session, claim, estimate_data)

                    # The carrier priced the rebuild, so it gets its Rebuild
                    # project (a WM-only estimate prices no rebuild)
                    if neg_data.get('estimate_category') != 'water_mitigation':
                        from app.domains.rebuild.auto_create import ensure_rebuild_project
                        ensure_rebuild_project(
                            session, claim,
                            reason='the carrier estimate was uploaded',
                            insurance_estimate_amount=rcv,
                        )

                    # Auto-create SupplementFollowUp for all supplements on this claim
                    from app.domains.supplement.models import SupplementRequest, SupplementFollowUp
                    supplements = (
                        session.query(SupplementRequest)
                        .filter(
                            SupplementRequest.claim_id == claim_id,
                            SupplementRequest.status.notin_(['approved', 'denied', 'withdrawn']),
                        )
                        .all()
                    )
                    rev_num = result.get('revision_number', '?')
                    rev_type = neg_data['revision_type'].replace('_', ' ').title()
                    for sup in supplements:
                        followup = SupplementFollowUp(
                            supplement_id=sup.id,
                            contact_method="email",
                            contact_name=neg_data.get('received_from', 'Insurance Company'),
                            summary=(
                                f"Updated insurance estimate received (Rev #{rev_num} - {rev_type}). "
                                f"RCV: ${rcv:,.2f}, ACV: ${acv:,.2f}"
                            ),
                            response_received=True,
                            response_date=datetime.now(timezone.utc),
                            response_summary=(
                                f"Insurance company issued updated estimate. "
                                f"RCV: ${rcv:,.2f}, ACV: ${acv:,.2f}, "
                                f"Depreciation: ${depreciation:,.2f}"
                            ),
                        )
                        session.add(followup)

                    session.commit()
        except Exception as e:
            logger.warning(f"Error updating claim after estimate upload: {e}")

        return result
    except Exception as e:
        logger.error(f"Error uploading insurance estimate: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/supplements/insurance-estimates/{claim_id}/{negotiation_id}")
def update_insurance_estimate(
    claim_id: str,
    negotiation_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Update an existing insurance estimate negotiation.

    Request body (all optional):
    - acv_amount, rcv_amount, depreciation_amount, deductible: float
    - revision_type: str
    - date_received, received_from, notes: str
    - sections_data: list of section objects
    """
    _require_negotiation(db, current_staff, negotiation_id)
    try:
        from app.domains.client.models import ClaimNegotiation
        database = get_database()
        session = database.get_session()
        try:
            neg = session.query(ClaimNegotiation).filter(
                ClaimNegotiation.id == negotiation_id,
                ClaimNegotiation.claim_id == claim_id,
            ).first()
            if not neg:
                raise HTTPException(status_code=404, detail="Negotiation not found")

            updatable_fields = [
                'acv_amount', 'rcv_amount', 'depreciation_amount', 'deductible',
                'revision_type', 'estimate_category', 'date_received', 'received_from', 'notes',
                'sections_data',
            ]
            deductible_changed = (
                'deductible' in data
                and float(data['deductible'] or 0) != float(neg.deductible or 0)
            )
            for field in updatable_fields:
                if field in data:
                    setattr(neg, field, data[field])

            # Same rule as a new upload: the estimate's deductible becomes the claim's
            if deductible_changed:
                from app.domains.client.models import Claim
                claim = session.query(Claim).filter(Claim.id == claim_id).first()
                if claim:
                    claim.insurance_deductible = data['deductible'] or 0

            from app.domains.supplement.service import sync_original_amount
            sync_original_amount(session, claim_id)

            session.commit()

            # Return updated record
            from decimal import Decimal
            result = {}
            for col in neg.__table__.columns:
                val = getattr(neg, col.name)
                if isinstance(val, Decimal):
                    val = float(val)
                elif hasattr(val, 'isoformat'):
                    val = val.isoformat()
                elif isinstance(val, (int, float, str, bool, list, dict)) or val is None:
                    pass
                else:
                    val = str(val)
                result[col.name] = val

            return result
        finally:
            session.close()
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error updating insurance estimate: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/supplements/insurance-estimates/{claim_id}/{negotiation_id}/replace-pdf")
def replace_insurance_estimate_pdf(
    claim_id: str,
    negotiation_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Replace PDF for an existing insurance estimate negotiation.

    Request body:
    - file_id: str (pre-uploaded file ID)
    """
    _require_negotiation(db, current_staff, negotiation_id)
    try:
        file_id = data.get('file_id')
        if not file_id:
            raise HTTPException(status_code=400, detail="file_id is required")

        from app.domains.file.models import File
        from app.domains.client.models import ClaimNegotiation
        database = get_database()
        session = database.get_session()
        try:
            # Resolve file record
            file_rec = session.query(File).filter(
                File.id == file_id, File.is_active == True
            ).first()
            if not file_rec:
                raise HTTPException(status_code=404, detail="File not found")

            # Update negotiation
            neg = session.query(ClaimNegotiation).filter(
                ClaimNegotiation.id == negotiation_id,
                ClaimNegotiation.claim_id == claim_id,
            ).first()
            if not neg:
                raise HTTPException(status_code=404, detail="Negotiation not found")

            neg.document_url = str(file_rec.id)
            neg.document_name = file_rec.original_name
            session.commit()

            return {"success": True, "document_url": str(file_rec.id), "document_name": file_rec.original_name}
        finally:
            session.close()
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error replacing estimate PDF: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/supplements/insurance-estimates/extract-pdf/{file_id}")
def extract_insurance_estimate_pdf(file_id: str, current_staff=Depends(get_current_staff)):
    """Extract summary amounts (RCV, ACV, depreciation, deductible) from an uploaded PDF.

    Returns parsed totals and per-section breakdown for auto-filling the upload form.
    """
    try:
        from app.domains.file.models import File
        database = get_database()
        session = database.get_session()
        try:
            file_rec = session.query(File).filter(
                File.id == file_id, File.is_active == True
            ).first()
            if not file_rec:
                raise HTTPException(status_code=404, detail="File not found")

            # Resolve PDF path using the extraction service helper
            from app.domains.insurance_extraction.service import InsuranceExtractionService
            ext_svc = InsuranceExtractionService(session)
            pdf_path, tmp_path = ext_svc._resolve_pdf_path(file_rec.url, file_rec.storage_provider)

            try:
                from app.domains.insurance_extraction.parsers.xactimate_reference_parser import (
                    parse_estimate,
                )
                result = parse_estimate(pdf_path)
            finally:
                if tmp_path:
                    import os
                    try:
                        os.unlink(tmp_path)
                    except OSError:
                        pass

            header = {
                k: result.get(k)
                for k in ("carrier", "claim_number", "insured", "date_of_loss",
                           "deductible", "estimate_id")
                if result.get(k) is not None
            }

            # The carrier's own summary per coverage, never sums of line items
            from app.domains.insurance_extraction.parsers.estimate_summary import (
                parse_estimate_summary,
            )
            parsed = parse_estimate_summary(result.get("_page_texts", []))
            if not parsed["sections"]:
                return {
                    "success": False,
                    "totals": None,
                    "sections": [],
                    "header": header,
                    "error": "No estimate summary found in the PDF",
                }

            return {
                "success": True,
                "totals": parsed["totals"],
                "sections": parsed["sections"],
                "header": header,
            }
        finally:
            session.close()
    except HTTPException:
        raise
    except Exception as e:
        logger.warning(f"PDF extraction failed (non-critical): {e}")
        return {
            "success": False,
            "totals": None,
            "sections": [],
            "header": {},
            "error": str(e),
        }


@router.delete("/supplements/insurance-estimates/{claim_id}/{negotiation_id}")
def delete_insurance_estimate(
    claim_id: str,
    negotiation_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Delete an insurance estimate negotiation record."""
    _require_negotiation(db, current_staff, negotiation_id)
    try:
        from app.domains.client.models import ClaimNegotiation
        database = get_database()
        session = database.get_session()
        try:
            neg = session.query(ClaimNegotiation).filter(
                ClaimNegotiation.id == negotiation_id,
                ClaimNegotiation.claim_id == claim_id,
            ).first()
            if not neg:
                raise HTTPException(status_code=404, detail="Negotiation not found")
            session.delete(neg)
            session.flush()
            from app.domains.supplement.service import sync_original_amount
            sync_original_amount(session, claim_id)
            session.commit()
            return {"message": "Estimate deleted successfully"}
        finally:
            session.close()
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error deleting insurance estimate: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/supplements/{supplement_id}", response_model=SupplementRequestResponse)
def get_supplement(supplement_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    result = service.get_request(supplement_id)
    if not result:
        raise HTTPException(status_code=404, detail="Supplement request not found")
    return result


@router.post("/supplements", response_model=SupplementRequestResponse)
def create_supplement(
    data: SupplementRequestCreate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    require_claim(db, current_staff, data.claim_id)
    service = _get_service()
    try:
        return service.create_request(data.dict())
    except Exception as e:
        logger.error(f"Error creating supplement: {e}")
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/supplements/{supplement_id}", response_model=SupplementRequestResponse)
def update_supplement(
    supplement_id: str,
    data: SupplementRequestUpdate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    update_data = data.dict(exclude_unset=True)
    result = service.update_request(supplement_id, update_data)
    if not result:
        raise HTTPException(status_code=404, detail="Supplement request not found")
    return result


@router.delete("/supplements/{supplement_id}")
def delete_supplement(supplement_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    if not service.delete_request(supplement_id):
        raise HTTPException(status_code=404, detail="Supplement request not found")
    return {"success": True}


# ============================================================
# Bid Item Estimates
# ============================================================

@router.get("/supplements/{supplement_id}/bid-items", response_model=List[BidItemEstimateResponse])
def list_bid_items(supplement_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    return service.get_bid_items_by_supplement(supplement_id)


@router.post("/supplements/{supplement_id}/bid-items", response_model=BidItemEstimateResponse)
def create_bid_item(
    supplement_id: str,
    data: BidItemEstimateCreate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    item_data = data.dict()
    item_data['supplement_id'] = supplement_id
    # Who added it decides whether a public adjuster may change it later
    item_data['created_by_id'] = str(current_staff.id)
    try:
        return service.create_bid_item(item_data)
    except Exception as e:
        logger.error(f"Error creating bid item: {e}")
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/supplements/{supplement_id}/bid-items/{item_id}", response_model=BidItemEstimateResponse)
def update_bid_item(
    supplement_id: str,
    item_id: str,
    data: BidItemEstimateUpdate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_on_supplement(db, current_staff, BidItemEstimate, item_id, "Bid item")
    require_may_change_bid_item(db, current_staff, item_id)
    service = _get_service()
    update_data = data.dict(exclude_unset=True)
    try:
        result = service.update_bid_item(item_id, update_data)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not result:
        raise HTTPException(status_code=404, detail="Bid item not found")
    return result


@router.delete("/supplements/{supplement_id}/bid-items/{item_id}")
def delete_bid_item(
    supplement_id: str,
    item_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_on_supplement(db, current_staff, BidItemEstimate, item_id, "Bid item")
    require_may_change_bid_item(db, current_staff, item_id)
    service = _get_service()
    try:
        deleted = service.delete_bid_item(item_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not deleted:
        raise HTTPException(status_code=404, detail="Bid item not found")
    return {"success": True}


# ============================================================
# Review results (results.py)
# ============================================================
# Each answers with the supplement as it is after the change: an answer moves
# the comparison, the bid items' statuses and the supplement's own.

def _change_results(db, staff, supplement_id: str, change):
    """change(service) -> False when there is no such record"""
    _require_supplement(db, staff, supplement_id)
    refuse_public_adjuster(staff, "record supplement results")
    service = _get_service()
    try:
        found = change(service)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not found:
        raise HTTPException(status_code=404, detail="Not found")
    return service.get_request(supplement_id)


@router.post("/supplements/{supplement_id}/results", response_model=SupplementRequestResponse)
def create_result(
    supplement_id: str,
    data: SupplementResultInput,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    return _change_results(db, current_staff, supplement_id, lambda service: service.save_result(
        supplement_id, data.model_dump(), staff_id=str(current_staff.id)))


@router.put("/supplements/{supplement_id}/results/{result_id}", response_model=SupplementRequestResponse)
def update_result(
    supplement_id: str,
    result_id: str,
    data: SupplementResultInput,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    return _change_results(db, current_staff, supplement_id, lambda service: service.save_result(
        supplement_id, data.model_dump(), result_id=result_id, staff_id=str(current_staff.id)))


@router.delete("/supplements/{supplement_id}/results/{result_id}", response_model=SupplementRequestResponse)
def delete_result(
    supplement_id: str,
    result_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    return _change_results(db, current_staff, supplement_id, lambda service: service.delete_result(
        supplement_id, result_id))


@router.put("/supplements/{supplement_id}/final-approval", response_model=SupplementRequestResponse)
def set_final_approval(
    supplement_id: str,
    data: SupplementFinalApproval,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    return _change_results(db, current_staff, supplement_id, lambda service: service.finalize_approval(
        supplement_id, data.amount, data.update_rebuild, staff_id=str(current_staff.id)))


# ============================================================
# Supplement Follow-ups
# ============================================================

@router.get("/supplements/{supplement_id}/followups", response_model=List[SupplementFollowUpResponse])
def list_followups(supplement_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    return service.get_followups(supplement_id)


@router.post("/supplements/{supplement_id}/followups", response_model=SupplementFollowUpResponse)
def create_followup(
    supplement_id: str,
    data: SupplementFollowUpCreate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    followup_data = data.dict()
    followup_data['supplement_id'] = supplement_id
    try:
        return service.create_followup(followup_data)
    except Exception as e:
        logger.error(f"Error creating followup: {e}")
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/supplements/{supplement_id}/followups/{followup_id}", response_model=SupplementFollowUpResponse)
def update_followup(
    supplement_id: str,
    followup_id: str,
    data: SupplementFollowUpUpdate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_on_supplement(db, current_staff, SupplementFollowUp, followup_id, "Follow-up")
    service = _get_service()
    update_data = data.dict(exclude_unset=True)
    result = service.update_followup(followup_id, update_data)
    if not result:
        raise HTTPException(status_code=404, detail="Follow-up not found")
    return result


@router.post("/supplements/{supplement_id}/send-info-request")
def send_info_request(
    supplement_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Send an info request email to PA or contractor and create a followup record.

    Request body:
    - to_email: str
    - to_name: str
    - request_to_type: str (public_adjuster | contractor)
    - items_needed: list[{description: str}]
    - subject: str (optional, auto-generated if not provided)
    - body_html: str (optional, auto-generated if not provided)
    - email_account_id: str (optional)
    """
    _require_supplement(db, current_staff, supplement_id)
    service = _get_service()
    try:
        result = service.send_info_request(supplement_id, data, sender=current_staff)
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error sending info request: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to send: {str(e)}")


@router.post("/supplements/{supplement_id}/followups/{followup_id}/resend")
def resend_info_request(
    supplement_id: str,
    followup_id: str,
    data: dict = {},
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Resend/follow-up on an existing info request.

    Request body (optional):
    - additional_message: str
    - email_account_id: str
    """
    _require_on_supplement(db, current_staff, SupplementFollowUp, followup_id, "Info request")
    service = _get_service()
    try:
        result = service.resend_info_request(supplement_id, followup_id, data, sender=current_staff)
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error resending info request: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to resend: {str(e)}")


# ============================================================
# Rebuild Company Assignment
# ============================================================

@router.put("/supplements/claim/{claim_id}/rebuild-company")
def assign_rebuild_company(
    claim_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Assign or update the reconstruction company for a claim.

    Request body:
    - company_id: str (UUID of the company)
    """
    require_claim(db, current_staff, claim_id)
    service = _get_service()
    company_id = data.get("company_id")
    if not company_id:
        raise HTTPException(status_code=400, detail="company_id is required")
    try:
        return service.assign_rebuild_company(claim_id, company_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"Error assigning rebuild company: {e}")
        raise HTTPException(status_code=500, detail=str(e))


# ============================================================
# Send to PA
# ============================================================

@router.get("/supplements/claim-pa/{claim_id}")
def get_claim_pa_info(claim_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    """Get PA contact info for a claim (used when creating a supplement)."""
    require_claim(db, current_staff, claim_id)
    service = _get_service()
    result = service.get_claim_pa_info(claim_id)
    return result or {}


@router.get("/supplements/{supplement_id}/pa-info")
def get_pa_info(supplement_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    """Get PA contact info + CC candidates for a supplement."""
    _require_supplement(db, current_staff, supplement_id, "Supplement")
    service = _get_service()
    result = service.get_pa_info(supplement_id)
    if not result:
        raise HTTPException(status_code=404, detail="Supplement not found")
    return result


@router.post("/supplements/{supplement_id}/generate-pa-email")
def generate_pa_email(
    supplement_id: str,
    custom_notes: str = Query("", description="Additional notes to include"),
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Generate preset email content for sending supplement to PA."""
    _require_supplement(db, current_staff, supplement_id, "Supplement")
    service = _get_service()
    result = service.generate_pa_email_content(supplement_id, custom_notes)
    if not result.get("subject"):
        raise HTTPException(status_code=404, detail="Supplement not found")
    return result


@router.post("/supplements/{supplement_id}/send-to-pa")
def send_to_pa(
    supplement_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Send supplement bid items to PA via email with PDF attachments.

    Request body:
    - to_addresses: list of PA email addresses
    - cc_addresses: list of CC email addresses
    - subject: email subject
    - body_html: email body HTML
    - pa_name: PA name (for tracking)
    - email_account_id: optional sending account
    """
    _require_supplement(db, current_staff, supplement_id, "Supplement")
    refuse_public_adjuster(current_staff, "send bid items to a public adjuster")
    service = _get_service()
    try:
        result = service.send_to_pa(supplement_id, data, sender=current_staff)
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error sending to PA: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to send: {str(e)}",
        )


@router.post("/supplements/{supplement_id}/followups/{followup_id}/reply")
def reply_to_info_request(
    supplement_id: str,
    followup_id: str,
    data: dict,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Send a reply email in an existing info request conversation thread.

    Request body:
    - body_html: str (reply message HTML)
    - email_account_id: str (optional)
    """
    _require_on_supplement(db, current_staff, SupplementFollowUp, followup_id, "Followup")
    body_html = (data.get("body_html") or "").strip()
    if not body_html:
        raise HTTPException(status_code=400, detail="body_html is required")

    try:
        from app.domains.claim_followup.service import ClaimFollowUpService
        database = get_database()
        session = database.get_session()
        try:
            followup = session.query(SupplementFollowUp).filter(
                SupplementFollowUp.id == followup_id,
                SupplementFollowUp.supplement_id == supplement_id,
            ).first()
            if not followup:
                raise HTTPException(status_code=404, detail="Followup not found")

            to_email = followup.contact_email
            if not to_email:
                raise HTTPException(status_code=400, detail="No contact email")
            from app.domains.supplement.service import (
                NO_ACCOUNT_ON_INFO_REQUEST,
                info_request_sending_account,
            )
            account_id = data.get("email_account_id") or info_request_sending_account(
                session, followup
            )
            if not account_id:
                raise HTTPException(status_code=400, detail=NO_ACCOUNT_ON_INFO_REQUEST)

            # Build subject (Re: original subject)
            from app.domains.claim_followup.models import SentEmail
            subject = "Re: Info Request"
            if followup.sent_email_id:
                sent = session.query(SentEmail).filter(
                    SentEmail.id == followup.sent_email_id
                ).first()
                if sent and sent.subject:
                    subj = sent.subject
                    if not subj.lower().startswith("re:"):
                        subj = f"Re: {subj}"
                    subject = subj

            # Send via SMTP
            email_service = ClaimFollowUpService()
            sup = followup.supplement
            claim_id = str(sup.claim_id) if sup else ""
            email_result = email_service.send_email({
                "claim_id": claim_id,
                "email_account_id": account_id,
                "to_addresses": [to_email],
                "subject": subject,
                "body_html": body_html,
                "attachments": [],
            }, sender=current_staff)

            from datetime import datetime, timezone
            now = datetime.now(timezone.utc)

            # Update followup tracking
            followup.sent_email_id = email_result.get("id")
            followup.info_status = "awaiting_response"
            followup.follow_up_count = (followup.follow_up_count or 0) + 1
            followup.last_follow_up_date = now

            # Append to conversation
            conv = list(followup.conversation or [])
            conv.append({
                "type": "sent",
                "date": now.isoformat(),
                "sender": email_result.get("from_address", ""),
                "body_html": body_html,
                "summary": "Reply sent",
            })
            followup.conversation = conv
            session.commit()

            return {
                "success": True,
                "email_id": str(email_result.get("id", "")),
            }
        finally:
            session.close()
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error replying to info request: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/supplements/polish-scope-notes")
def polish_scope_notes(data: dict, current_staff=Depends(get_current_staff)):
    """Use AI to polish rough scope notes into professional language for PA communication.

    Request body:
    - notes: str (raw scope notes to polish)
    - estimate_type: str (optional, e.g. 'xactimate', 'bathroom')
    """
    notes = (data.get("notes") or "").strip()
    if not notes:
        raise HTTPException(status_code=400, detail="notes is required")

    estimate_type = data.get("estimate_type", "")

    system_prompt = (
        "You are a professional insurance supplement writer. "
        "Polish the user's rough scope notes into clear, grammatically correct, professional language "
        "suitable for emailing a Public Adjuster (PA).\n\n"
        "STRICT RULES:\n"
        "- ONLY fix grammar, spelling, and sentence structure. Do NOT change the meaning.\n"
        "- Do NOT add scope items, details, quantities, or technical claims that are not in the original.\n"
        "- Do NOT remove or omit any scope items from the original.\n"
        "- You MAY interpret the user's intent from rough notes, but do NOT fabricate details that were not implied.\n"
        "- Keep all specific details exactly: room names, floor numbers, measurements, "
        "Xactimate codes (FCCAV, FCCPAD, etc.), item names.\n"
        "- Use construction/restoration industry terminology where the user already implies it.\n"
        "- Use bullet points (one per line starting with '• ') if there are multiple items.\n"
        "- Output ONLY the polished text. No explanations, no quotes, no preamble."
    )
    user_msg = f"Estimate type: {estimate_type}\nRough notes:\n{notes}"

    try:
        from app.core.config import settings
        import anthropic

        client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY)
        response = client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=300,
            system=system_prompt,
            messages=[{"role": "user", "content": user_msg}],
        )
        polished = response.content[0].text.strip()
        return {"polished": polished}
    except Exception as e:
        logger.error(f"Error polishing scope notes: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/supplements/polish-description-for-email")
def polish_description_for_email(data: dict, current_staff=Depends(get_current_staff)):
    """Use AI to organize rough bid item descriptions into professional HTML
    suitable for embedding in a PA email body.

    Request body:
    - descriptions: str (raw description text with scope changes)
    """
    descriptions = (data.get("descriptions") or "").strip()
    if not descriptions:
        raise HTTPException(status_code=400, detail="descriptions is required")

    system_prompt = (
        "You are a professional insurance supplement writer. "
        "Polish the user's rough scope notes into clear, professional language for an email to a Public Adjuster (PA). "
        "\n\nRules:"
        "\n- Group related items under short category headings."
        "\n- Format as HTML: use <p><strong> for headings, then lines separated by <br/>."
        "\n- Each item on its own line, starting with a bullet or dash is optional."
        "\n- Combine related items (e.g. multiple carpet items together)."
        "\n- Keep it concise and factual. Use construction/restoration terminology."
        "\n- Preserve ALL original scope items — do not add or remove any."
        "\n- Keep Xactimate line item codes (FCCAV, FCCPAD, etc.) when mentioned."
        "\n- Output ONLY the HTML. No explanations, no markdown, no ```."
        "\n- NO <h1>-<h4>, <ul>, <li>, <table> tags. Keep it simple: <p>, <strong>, <br/> only."
        "\n\nExample output:"
        "\n<p><strong>Flooring & Material Adjustments</strong><br/>"
        "\nAdded 1st-floor baseboard replacement (hardwood floor).<br/>"
        "\nAdded carpet replacement for 2nd-floor bedrooms (1, 2, and 3).<br/>"
        "\nAdjusted carpet and pad pricing per independent analysis; applied Xactimate line items FCCAV and FCCPAD.<br/>"
        "\nIncluded carpet disposal/waste fees.</p>"
        "\n<p><strong>Bid Items</strong><br/>"
        "\nIncluded Bathroom bid item.<br/>"
        "\nIncluded Pack-in/out bid item.</p>"
    )
    user_msg = f"Rough scope change notes:\n{descriptions}"

    try:
        from app.core.config import settings
        import anthropic

        client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY)
        response = client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=800,
            system=system_prompt,
            messages=[{"role": "user", "content": user_msg}],
        )
        polished_html = response.content[0].text.strip()
        return {"polished_html": polished_html}
    except Exception as e:
        logger.error(f"Error polishing description for email: {e}")
        raise HTTPException(status_code=500, detail=str(e))


def _extract_total_regex(text: str) -> float | None:
    """Try to extract total amount from PDF text using regex patterns."""
    import re

    # Patterns ordered by specificity (most specific first)
    patterns = [
        r"(?:grand\s+total|total\s+estimate|estimate\s+total|project\s+total|contract\s+(?:amount|total)|total\s+(?:cost|price|amount|due)|balance\s+due|amount\s+due|net\s+claim|total\s+rcv|replacement\s+cost\s+value)\s*[:\s]*\$?\s*([\d,]+\.?\d*)",
        r"(?:^|\n)\s*total\s*[:\s]*\$?\s*([\d,]+\.\d{2})\s*(?:\n|$)",
    ]

    best = None
    for pattern in patterns:
        matches = re.findall(pattern, text, re.IGNORECASE | re.MULTILINE)
        for m in matches:
            try:
                val = float(m.replace(",", ""))
                if val > 0 and (best is None or val > best):
                    best = val
            except ValueError:
                continue
    return best


def _extract_total_ai(text: str) -> float | None:
    """Use Claude API to extract total amount from PDF text."""
    from app.core.config import settings

    if not settings.ANTHROPIC_API_KEY:
        return None

    # Truncate text: first 10K + last 5K chars (totals usually at end)
    if len(text) > 15000:
        text = text[:10000] + "\n...\n" + text[-5000:]

    system_prompt = (
        "You extract the TOTAL dollar amount from estimate/quote documents.\n"
        "Find the final total the customer pays. Look for labels like: "
        "Total, Grand Total, Total Amount, Total Cost, Estimate Total, "
        "Balance Due, Amount Due, Total Price, Project Total, Contract Amount, "
        "Total RCV, Net Claim, Replacement Cost Value.\n"
        "If multiple totals exist, return the largest/final one.\n"
        "Return ONLY valid JSON: {\"total_amount\": 12345.67}\n"
        "If no total found: {\"total_amount\": null}"
    )

    try:
        import anthropic
        import json

        client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY)
        response = client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=256,
            system=system_prompt,
            messages=[{"role": "user", "content": f"Extract the total amount:\n\n{text}"}],
        )
        raw = response.content[0].text.strip()
        # Extract JSON from response
        import re
        json_match = re.search(r'\{[^}]+\}', raw)
        if json_match:
            parsed = json.loads(json_match.group())
            val = parsed.get("total_amount")
            if val is not None:
                return float(val)
    except Exception as e:
        logger.warning(f"AI total extraction failed: {e}")
    return None


@router.post("/supplements/bid-items/extract-total")
async def extract_bid_item_total(
    file: UploadFile = File(...),
    current_staff=Depends(get_current_staff),
):
    """Extract total amount from any estimate/quote PDF.

    Uses regex first, falls back to Claude AI if regex fails.
    Returns { total_amount: float | null, source: "regex" | "ai" | "none" }
    """
    import os
    import tempfile

    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")

    tmp_path = None
    try:
        file_content = await file.read()

        tmp_fd, tmp_path = tempfile.mkstemp(suffix=".pdf")
        try:
            with os.fdopen(tmp_fd, "wb") as tmp_f:
                tmp_f.write(file_content)
        except Exception:
            try:
                os.close(tmp_fd)
            except OSError:
                pass
            raise

        # Extract text from PDF
        from app.domains.insurance_extraction.extractors.pdf_text_extractor import PdfTextExtractor
        extractor = PdfTextExtractor()
        pages = await asyncio.to_thread(extractor.extract_pages, tmp_path)
        full_text = "\n".join(pages)

        if not full_text.strip():
            return {"total_amount": None, "source": "none"}

        # Strategy 1: Regex
        regex_total = _extract_total_regex(full_text)
        if regex_total and regex_total > 0:
            return {"total_amount": round(regex_total, 2), "source": "regex"}

        # Strategy 2: AI fallback
        ai_total = await asyncio.get_event_loop().run_in_executor(
            None, _extract_total_ai, full_text
        )
        if ai_total and ai_total > 0:
            return {"total_amount": round(ai_total, 2), "source": "ai"}

        return {"total_amount": None, "source": "none"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error extracting bid item total: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if tmp_path and os.path.isfile(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
