"""
Water Mitigation API endpoints
"""

from app.common.services.document_resources import MIB, DocumentResourceError

import asyncio
import logging
import math
import os
import re
import threading
from datetime import date, datetime, time
from pathlib import Path
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app.common.services.media_types import is_heic, is_video
from app.core.database_factory import get_db_session
from app.core.interfaces import DatabaseSession
from app.domains.auth.dependencies import get_current_staff, get_current_user, require_screen

from .job_access import (
    company_for_new_job,
    document_access,
    job_access,
    job_child_condition,
    job_condition,
    photo_access,
    require_job,
    require_job_row,
    require_photos,
)
from .models import WaterMitigationJob, WMPhoto
from .schemas import (
    BulkUpdateDateRequest,
    BulkUpdatePhotoDatesByCategoryRequest,
    BulkUpdatePhotoDatesByCategoryResponse,
    CategoryCreate,
    CategoryResponse,
    GenerateDocumentRequest,
    GenerateReportRequest,
    PerspectiveCropRequest,
    GenerateReportResponse,
    JobCreate,
    JobFilters,
    JobListResponse,
    JobResponse,
    JobStatusUpdate,
    JobUpdate,
    PhotoListResponse,
    SameCustomerLead,
    SameCustomerQuery,
    PhotoLocationUpdate,
    ReportConfigCreate,
    ReportConfigResponse,
    ReportConfigUpdate,
    StatusHistoryResponse,
    WMDocumentResponse,
)
from .service import WaterMitigationService
from .template_api import router as template_router
from .adjuster_inbox_api import router as adjuster_inbox_router

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/water-mitigation", tags=["Water Mitigation"])

# Include template router as sub-router
router.include_router(template_router)
router.include_router(adjuster_inbox_router)

# The View grant (water_mitigation_view) leaves out the AI photo tools
_full_wm_access = Depends(require_screen("water_mitigation"))

# 404 unless the job / photo / document in the path is one the staff member
# may see (its claim is one of their companies', or the job is their company's)
_job_access = Depends(job_access)
_photo_access = Depends(photo_access)
_document_access = Depends(document_access)


def get_wm_service(db: DatabaseSession = Depends(get_db_session)) -> WaterMitigationService:
    """Get water mitigation service instance"""
    return WaterMitigationService(db)


def _attach_signature_fields(db: DatabaseSession, documents: list) -> list:
    """Re-derive signature_fields for each document from its source
    ContractTemplate.field_mappings, so re-editing a document still shows
    clickable signature/initial/date boxes at the template-mapped positions.
    """
    import json as _json

    from app.domains.contract.field_signing_api import _extract_signature_fields
    from app.domains.contract.models import ContractTemplate

    template_ids = {str(d.template_id) for d in documents if d.template_id}
    templates_by_id = {}
    if template_ids:
        templates = db.query(ContractTemplate).filter(
            ContractTemplate.id.in_(template_ids)
        ).all()
        templates_by_id = {str(t.id): t for t in templates}

    results = []
    for doc in documents:
        response = WMDocumentResponse.model_validate(doc)
        template = templates_by_id.get(str(doc.template_id)) if doc.template_id else None
        if template and template.field_mappings:
            try:
                mappings = _json.loads(template.field_mappings)
                response.signature_fields = [
                    f.model_dump() for f in _extract_signature_fields(mappings)
                ]
            except Exception as e:
                logger.warning(f"Failed to re-derive signature_fields for document {doc.id}: {e}")
        results.append(response)
    return results


# Job endpoints
@router.post("/jobs", response_model=JobResponse)
def create_job(
    job: JobCreate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Create new water mitigation job"""
    job.company_id = company_for_new_job(db, current_staff, job.company_id)
    try:
        created_job = service.create_job(job, created_by_id=current_staff.id)

        # Commit the transaction
        db.commit()

        # Auto-sync Client/Claim from WM Job
        try:
            from app.domains.client.client_sync_service import sync_client_from_wm_job
            # The row itself, which the sync writes to; the service only hands back dicts
            wm_job = db.query(WaterMitigationJob).filter(WaterMitigationJob.id == created_job['id']).first()
            if wm_job:
                sync_result = sync_client_from_wm_job(db, wm_job, homeowner_new=True, staff=current_staff)
                created_job['client_sync'] = sync_result
        except Exception as sync_err:
            logger.warning(f"Client sync after WM job create failed (non-fatal): {sync_err}")

        # Already a dict from service
        created_job['photo_count'] = 0

        return created_job
    except Exception as e:
        logger.error(f"Failed to create job: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/same-customer-leads", response_model=List[SameCustomerLead])
def find_same_customer_leads(
    query: SameCustomerQuery,
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    Lead jobs already here for the customer the job form is about to make one for: the
    same phone or email, or the same address. Only ones the staff member may see.
    """
    from sqlalchemy import func

    from .same_customer import full_address, same_customer_leads

    address = full_address(
        query.property_street or query.property_address,
        query.property_city, query.property_state, query.property_zipcode,
    )
    found = same_customer_leads(
        db, address=address, phone=query.homeowner_phone, email=query.homeowner_email,
        claim_number=query.claim_number,
    )
    if not found:
        return []

    condition = job_condition(db, current_staff)
    if condition is not None:
        visible = {
            row[0] for row in db.query(WaterMitigationJob.id).filter(
                WaterMitigationJob.id.in_([job.id for job, _ in found]), condition
            ).all()
        }
        found = [(job, reasons) for job, reasons in found if job.id in visible]

    photo_counts = dict(
        db.query(WMPhoto.job_id, func.count(WMPhoto.id)).filter(
            WMPhoto.job_id.in_([job.id for job, _ in found]),
            WMPhoto.is_trashed.is_(False),
        ).group_by(WMPhoto.job_id).all()
    ) if found else {}

    return [
        SameCustomerLead(
            id=job.id,
            property_address=job.property_address,
            homeowner_name=job.homeowner_name,
            homeowner_phone=job.homeowner_phone,
            homeowner_email=job.homeowner_email,
            claim_number=job.claim_number,
            status=job.status,
            sheet_name=job.google_sheet_name,
            row_number=job.google_sheet_row_number,
            photo_count=photo_counts.get(job.id, 0),
            created_at=job.created_at,
            reasons=reasons,
        )
        for job, reasons in found
    ]


# Filling in a Lead someone picked instead of making a new job leaves these alone: its
# address and where it stands are its own, and a switch always has a value
_NOT_FILLED_IN = {
    'property_address', 'property_street', 'property_city', 'property_state', 'property_zipcode',
    'active', 'mitigation_flag', 'payment_received',
}


def _has_value(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, dict)):
        return bool(value)
    return True


@router.post("/jobs/{job_id}/fill-in", response_model=JobResponse, dependencies=[_job_access])
def fill_in_job(
    job_id: UUID,
    job_update: JobUpdate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    The job form was about to make a job for a customer who already has this Lead, and
    someone picked the Lead instead. What was typed goes into the Lead where it has
    nothing yet; nothing it already has is replaced.
    """
    wm_job = db.query(WaterMitigationJob).filter(WaterMitigationJob.id == job_id).first()
    if not wm_job:
        raise HTTPException(status_code=404, detail="Job not found")

    filled = {
        key: value
        for key, value in job_update.model_dump(exclude_unset=True).items()
        if key not in _NOT_FILLED_IN and _has_value(value) and not _has_value(getattr(wm_job, key, None))
    }
    if filled:
        service.update_job(job_id, JobUpdate(**filled), updated_by_id=current_staff.id)
        db.commit()

    try:
        from app.domains.client.client_sync_service import sync_client_from_wm_job
        db.refresh(wm_job)
        sync_client_from_wm_job(db, wm_job, homeowner_new='homeowner_name' in filled, staff=current_staff)
    except Exception as sync_err:
        logger.warning(f"Client sync after filling in WM job failed (non-fatal): {sync_err}")

    job_dict = service.job_repo._convert_to_dict(service.get_job(job_id))
    job_dict['photo_count'] = service.photo_repo.count_by_job(job_id)
    return job_dict


@router.get("/jobs", response_model=JobListResponse)
def list_jobs(
    search: Optional[str] = None,
    # The list page repeats the param (?status=A&status=B); a single
    # comma-separated value still works
    status: Optional[List[str]] = Query(None),
    active: Optional[bool] = True,  # Default to True - only show active jobs
    hide_received: bool = False,  # Payment view: drop jobs already paid
    with_insurance: bool = False,  # Payment view: attach approved_amount_auto
    has_supplement: bool = False,  # Only jobs whose claim has a supplement request
    page: int = 1,
    page_size: int = 50,
    service: WaterMitigationService = Depends(get_wm_service),
    current_staff=Depends(get_current_staff)
):
    """List water mitigation jobs with filters (active jobs only by default)"""
    try:
        status_list = [s for value in status or [] for s in value.split(',') if s] or None

        jobs, total = service.list_jobs(
            search=search,
            status=status_list,
            active=active,
            hide_received=hide_received,
            has_supplement=has_supplement,
            page=page,
            page_size=page_size,
            scope=job_condition(service.session, current_staff)
        )

        insurance_amounts = {}
        if with_insurance:
            from .insurance_amount import insurance_amounts_for_jobs
            insurance_amounts = insurance_amounts_for_jobs(service.session, jobs)

        from .supplement_link import supplements_for_jobs
        supplements = supplements_for_jobs(service.session, jobs)

        from .client_nickname import client_nicknames_for_jobs
        nicknames = client_nicknames_for_jobs(service.session, jobs)

        # Convert to response
        job_dicts = []
        for job in jobs:
            job_dict = service.job_repo._convert_to_dict(job)
            job_dict['photo_count'] = getattr(job, 'photo_count', 0)
            job_dict['approved_amount_auto'] = insurance_amounts.get(str(job.id))
            job_dict['supplements'] = supplements.get(str(job.id), [])
            job_dict['client_nickname'] = nicknames.get(str(job.id))
            job_dicts.append(job_dict)

        total_pages = math.ceil(total / page_size) if total > 0 else 0

        return {
            'items': job_dicts,
            'total': total,
            'page': page,
            'page_size': page_size,
            'total_pages': total_pages
        }
    except Exception as e:
        logger.error(f"Failed to list jobs: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/jobs/{job_id}", response_model=JobResponse, dependencies=[_job_access])
def get_job(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Get job by ID"""
    job = service.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    job_dict = service.job_repo._convert_to_dict(job)
    photo_count = service.photo_repo.count_by_job(job_id)
    job_dict['photo_count'] = photo_count

    return job_dict


@router.get("/jobs/{job_id}/client", dependencies=[_job_access])
def get_job_client(
    job_id: UUID,
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff),
):
    """The client this job is under, for the job page's link to it: its claim's
    client, or for a job with no claim the one the client sync keeps it with
    (by address for a job entered by hand). Null when there's none yet or the
    staff member can't open that client."""
    from app.domains.auth.company_scope import can_see_client
    from app.domains.client.client_sync_service import ClientSyncService

    job = db.query(WaterMitigationJob).filter(WaterMitigationJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    client = ClientSyncService(db, current_staff).find_client(job)
    if not client or not can_see_client(db, current_staff, client.id):
        return None
    return {'id': str(client.id), 'name': client.display_name}


@router.put("/jobs/{job_id}", response_model=JobResponse, dependencies=[_job_access])
def update_job(
    job_id: UUID,
    job_update: JobUpdate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff),
):
    """Update job"""
    from app.domains.client.client_sync_service import sync_client_from_wm_job

    # A name filled in where there was none is someone new to the job's client;
    # changing a name that was there is a correction
    before_job = db.query(WaterMitigationJob).filter(WaterMitigationJob.id == job_id).first()
    had_homeowner = bool(before_job and (before_job.homeowner_name or '').strip())

    updated_job = service.update_job(job_id, job_update)
    if not updated_job:
        raise HTTPException(status_code=404, detail="Job not found")

    # Commit the transaction
    db.commit()

    # Auto-sync Client/Claim from updated WM Job
    try:
        wm_job = db.query(WaterMitigationJob).filter(WaterMitigationJob.id == job_id).first()
        if wm_job:
            sync_client_from_wm_job(db, wm_job, homeowner_new=not had_homeowner, staff=current_staff)
    except Exception as sync_err:
        logger.warning(f"Client sync after WM job update failed (non-fatal): {sync_err}")

    job_dict = service.job_repo._convert_to_dict(updated_job)
    photo_count = service.photo_repo.count_by_job(job_id)
    job_dict['photo_count'] = photo_count

    return job_dict


@router.patch("/jobs/{job_id}/status", response_model=JobResponse, dependencies=[_job_access])
def update_job_status(
    job_id: UUID,
    status_update: JobStatusUpdate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update job status"""
    updated_job = service.update_job_status(job_id, status_update)
    if not updated_job:
        raise HTTPException(status_code=404, detail="Job not found")

    # Commit the transaction
    db.commit()

    job_dict = service.job_repo._convert_to_dict(updated_job)
    photo_count = service.photo_repo.count_by_job(job_id)
    job_dict['photo_count'] = photo_count

    return job_dict


class ToggleActiveRequest(BaseModel):
    """Toggle active status request schema"""
    active: bool


@router.patch("/jobs/{job_id}/active", dependencies=[_job_access])
def toggle_job_active(
    job_id: UUID,
    request: ToggleActiveRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Toggle job active status"""
    updated_job = service.toggle_job_active(job_id, request.active)
    if not updated_job:
        raise HTTPException(status_code=404, detail="Job not found")

    # Commit the transaction
    db.commit()

    return {"id": str(job_id), "active": request.active}


@router.delete("/jobs/{job_id}", dependencies=[_job_access])
def delete_job(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Delete job"""
    success = service.delete_job(job_id)
    if not success:
        raise HTTPException(status_code=404, detail="Job not found")

    # Commit the transaction
    db.commit()

    return {"message": "Job deleted successfully"}


# Category endpoints
@router.post("/categories", response_model=CategoryResponse)
def create_category(
    category: CategoryCreate,
    client_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Create new category"""
    try:
        created_category = service.create_category(category, client_id)

        # Commit the transaction
        db.commit()

        return service.category_repo._convert_to_dict(created_category)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Failed to create category: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/categories", response_model=List[CategoryResponse])
def list_categories(
    client_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """List categories for client"""
    categories = service.get_categories(client_id)
    return [service.category_repo._convert_to_dict(category) for category in categories]


@router.put("/categories/{category_id}", response_model=CategoryResponse)
def update_category(
    category_id: UUID,
    category_name: Optional[str] = None,
    color_code: Optional[str] = None,
    display_order: Optional[int] = None,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update category"""
    try:
        category = service.get_category(category_id)
        if not category:
            raise HTTPException(status_code=404, detail="Category not found")

        # Build update data from provided parameters
        update_data = {}
        if category_name is not None:
            update_data['category_name'] = category_name
        if color_code is not None:
            update_data['color_code'] = color_code
        if display_order is not None:
            update_data['display_order'] = display_order

        if not update_data:
            raise HTTPException(status_code=400, detail="No fields provided for update")

        updated_category = service.category_repo.update(category_id, update_data)

        # Commit the transaction
        db.commit()

        return service.category_repo._convert_to_dict(updated_category)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update category: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/categories/{category_id}")
def delete_category(
    category_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Delete category"""
    success = service.delete_category(category_id)
    if not success:
        raise HTTPException(status_code=404, detail="Category not found")

    # Commit the transaction
    db.commit()

    return {"message": "Category deleted successfully"}


# Status history endpoint
@router.get("/jobs/{job_id}/status-history", response_model=List[StatusHistoryResponse], dependencies=[_job_access])
def get_status_history(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Get job status history"""
    history = service.get_status_history(job_id)
    return [service.status_history_repo._convert_to_dict(h) for h in history]


# Photo endpoints
@router.post("/jobs/{job_id}/photos", dependencies=[_job_access])
async def upload_photo(
    job_id: UUID,
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Upload photo to job"""
    try:
        photo = await service.upload_photo(job_id, file, title, description)

        # Commit the transaction
        db.commit()

        _invalidate_photo_list_cache()

        uploaded = service.photo_repo._convert_to_dict(photo)
        if is_video(uploaded.get('mime_type')):
            from app.domains.file.video_service import OWNER_WM_PHOTO, queue_processing
            queue_processing(OWNER_WM_PHOTO, uploaded['id'])
        return uploaded
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Failed to upload photo: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/jobs/{job_id}/photos", response_model=PhotoListResponse, dependencies=[_job_access])
async def list_photos(
    job_id: UUID,
    category_filter: Optional[str] = None,
    uncategorized_only: bool = False,
    source_filter: Optional[str] = None,
    level_filter: Optional[str] = None,
    room_filter: Optional[str] = None,
    photos_only: bool = False,
    page: int = 1,
    page_size: int = 50,
    skip: Optional[int] = None,
    sort_by: str = 'captured_date',
    sort_order: str = 'desc',
    service: WaterMitigationService = Depends(get_wm_service)
):
    """List photos and videos for job with pagination and optional category filtering

    Args:
        job_id: Job UUID
        category_filter: Comma-separated list of categories to filter by (OR logic)
        uncategorized_only: If True, only return photos without category
        source_filter: Filter by source (companycam, magicplan, manual_upload)
        level_filter: Comma-separated list of location levels to filter by (OR logic)
        room_filter: Comma-separated list of location rooms to filter by (OR logic)
        photos_only: Leave out videos, for choosing pictures to put in a document
        page: Page number (1-indexed)
        page_size: Number of items per page (default: 50, max: 200)
        skip: Explicit offset override. Required when callers use a variable
              page_size across requests (e.g. infinite scroll with a smaller
              first page) - `page` alone cannot compute a correct offset in
              that case and rows would be skipped or re-fetched.
        sort_by: Field to sort by (default: captured_date)
        sort_order: Sort order 'asc' or 'desc' (default: desc)
    """
    import time as _time

    # In-memory response cache for photo listings (30-second TTL)
    # Dramatically reduces DB load for repeated requests (tab switches, polling)
    if not hasattr(list_photos, '_cache'):
        list_photos._cache = {}
        list_photos._cache_ts = {}

    cache_key = f"{job_id}:{page}:{page_size}:{skip}:{sort_by}:{sort_order}:{category_filter}:{uncategorized_only}:{source_filter}:{level_filter}:{room_filter}:{photos_only}"
    cached = list_photos._cache.get(cache_key)
    cached_ts = list_photos._cache_ts.get(cache_key, 0)
    if cached and (_time.time() - cached_ts) < 30:
        return cached

    # Limit page_size to prevent excessive queries
    page_size = min(page_size, 200)
    page = max(page, 1)
    if skip is not None:
        skip = max(skip, 0)

    # Parse category filter
    categories = None
    if category_filter:
        categories = [c.strip() for c in category_filter.split(',') if c.strip()]
        if not categories:
            categories = None

    # Parse location filters
    levels = None
    if level_filter:
        levels = [lvl.strip() for lvl in level_filter.split(',') if lvl.strip()]
        if not levels:
            levels = None

    rooms = None
    if room_filter:
        rooms = [r.strip() for r in room_filter.split(',') if r.strip()]
        if not rooms:
            rooms = None

    # Get paginated photos with filters applied at database level (more efficient)
    similar_groups = None
    if sort_by == 'similarity':
        photos, total, similar_groups = service.photo_repo.find_by_job_similarity_ordered(
            job_id=job_id,
            page=page,
            page_size=page_size,
            skip=skip,
            category_filter=categories,
            uncategorized_only=uncategorized_only,
            source_filter=source_filter,
            level_filter=levels,
            room_filter=rooms,
            photos_only=photos_only
        )
    else:
        photos, total = service.photo_repo.find_by_job_paginated(
            job_id=job_id,
            page=page,
            page_size=page_size,
            skip=skip,
            sort_by=sort_by,
            sort_order=sort_order,
            category_filter=categories,
            uncategorized_only=uncategorized_only,
            source_filter=source_filter,
            level_filter=levels,
            room_filter=rooms,
            photos_only=photos_only
        )

    # Calculate total pages (handle None total for performance optimization)
    if total is not None and total > 0:
        total_pages = math.ceil(total / page_size)
    else:
        total_pages = None

    # Identify CompanyCam photos that need URL resolution
    companycam_photos = []
    companycam_external_ids = []

    for photo in photos:
        if photo.source == 'companycam' and photo.external_id:
            companycam_photos.append(photo)
            try:
                companycam_external_ids.append(int(photo.external_id))
            except (ValueError, TypeError):
                continue

    # Only fetch CompanyCam URLs if there are CompanyCam photos (skip entirely otherwise)
    companycam_urls = {}  # {external_id: {'thumbnail': url, 'web': url}}
    if companycam_external_ids:
        from app.core.cache import get_cache
        from app.core.config import settings

        cache = get_cache()

        # Check cache and file_path for existing URLs
        for photo in companycam_photos:
            try:
                external_id = int(photo.external_id)
                cache_key_thumbnail = f"companycam:photo:url:{external_id}:thumbnail"
                cache_key_web = f"companycam:photo:url:{external_id}:web"
                thumbnail_url = await cache.get(cache_key_thumbnail)
                web_url = await cache.get(cache_key_web)

                # Also check if file_path contains a CompanyCam URL
                if not thumbnail_url and photo.file_path and \
                   photo.file_path.startswith('https://img.companycam.com'):
                    web_url = photo.file_path
                    if 'rs:fit:400:400' in photo.file_path:
                        thumbnail_url = photo.file_path.replace(
                            'rs:fit:400:400', 'rs:fit:250:250'
                        )
                    elif 'rs:fit:4032:4032' in photo.file_path:
                        thumbnail_url = photo.file_path.replace(
                            'rs:fit:4032:4032', 'rs:fit:250:250'
                        )

                if thumbnail_url and web_url:
                    companycam_urls[external_id] = {
                        'thumbnail': thumbnail_url,
                        'web': web_url
                    }
            except (ValueError, TypeError):
                continue

        # Fetch missing URLs from API in batch with timeout
        missing_ids = [eid for eid in companycam_external_ids if eid not in companycam_urls]
        if missing_ids and settings.ENABLE_INTEGRATIONS and settings.COMPANYCAM_API_KEY:
            try:
                from ..integrations.companycam.client import CompanyCamClient

                companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)

                try:
                    photos_data = await asyncio.wait_for(
                        companycam_client.get_photos_batch(missing_ids),
                        timeout=2.0
                    )

                    for external_id in missing_ids:
                        photo_data = photos_data.get(external_id)
                        if not photo_data or 'uris' not in photo_data:
                            continue

                        uris = photo_data['uris']
                        if not isinstance(uris, list):
                            continue

                        thumbnail_url = None
                        web_url = None

                        for uri_item in uris:
                            if not isinstance(uri_item, dict):
                                continue

                            uri_type = uri_item.get('type')
                            uri_value = uri_item.get('uri') or uri_item.get('url')

                            if not uri_type or not uri_value:
                                continue

                            # Cache all size URLs
                            cache_key = f"companycam:photo:url:{external_id}:{uri_type}"
                            await cache.set(cache_key, uri_value, ttl=86400)

                            if uri_type == 'thumbnail':
                                thumbnail_url = uri_value
                            elif uri_type == 'web':
                                web_url = uri_value

                        if thumbnail_url or web_url:
                            companycam_urls[external_id] = {
                                'thumbnail': thumbnail_url,
                                'web': web_url
                            }
                except asyncio.TimeoutError:
                    logger.warning(f"CompanyCam batch fetch timed out after 2s for {len(missing_ids)} photos, using preview endpoints")
                except Exception as e:
                    logger.warning(f"Failed to batch fetch CompanyCam URLs: {e}")
            except Exception as e:
                logger.warning(f"Failed to batch fetch CompanyCam URLs: {e}")

    video_ids = [str(photo.id) for photo in photos if is_video(photo.mime_type)]
    videos = {}
    if video_ids:
        from app.domains.file.video_service import OWNER_WM_PHOTO, video_fields
        videos = await asyncio.to_thread(video_fields, OWNER_WM_PHOTO, video_ids)

    # Convert photos to dict and add preview URLs
    items = []
    for photo in photos:
        photo_dict = service.photo_repo._convert_to_dict(photo)

        # Generate preview URL based on photo source and storage
        preview_url = None
        thumbnail_url = None
        fallback_preview = f"/api/water-mitigation/photos/{photo.id}/preview?size=web"
        fallback_thumbnail = f"/api/water-mitigation/photos/{photo.id}/preview?size=thumbnail"

        storage_prov = getattr(photo, 'storage_provider', None)
        db_thumb = getattr(photo, 'storage_thumbnail_url', None) or ''
        db_web = getattr(photo, 'storage_web_url', None) or ''

        # Priority 1: DB-stored CDN URLs (fastest — no API/proxy needed)
        if storage_prov != 'gdrive':
            if db_thumb.startswith('http') and db_web.startswith('http'):
                thumbnail_url = db_thumb
                preview_url = db_web
            elif db_thumb.startswith('http'):
                thumbnail_url = db_thumb
                preview_url = db_thumb

        # Priority 2: CompanyCam Redis-cached CDN URLs
        if not thumbnail_url and photo.source == 'companycam' and photo.external_id:
            try:
                external_id = int(photo.external_id)
                urls = companycam_urls.get(external_id, {})

                if urls.get('thumbnail') and urls.get('web'):
                    thumbnail_url = urls['thumbnail']
                    preview_url = urls['web']
            except (ValueError, TypeError):
                pass

        # Priority 3: Fallback to preview endpoint (proxy)
        if not thumbnail_url:
            thumbnail_url = fallback_thumbnail
            preview_url = fallback_preview

        if is_video(photo.mime_type):
            video = videos.get(str(photo.id), {})
            photo_dict['video_url'] = f"/api/water-mitigation/photos/{photo.id}/video"
            photo_dict['video_status'] = video.get('video_status')
            photo_dict['duration_seconds'] = video.get('duration_seconds')
            # A browser keeps the stand-in shown until the poster's made under another address
            if preview_url == fallback_preview:
                ready = video.get('video_status') or 'pending'
                preview_url = f"{fallback_preview}&v={ready}"
                thumbnail_url = f"{fallback_thumbnail}&v={ready}"

        photo_dict['preview_url'] = preview_url
        photo_dict['thumbnail_url'] = thumbnail_url

        if similar_groups is not None:
            group, group_size, index = similar_groups.get(str(photo.id), (None, 1, 1))
            if group is not None:
                photo_dict['similar_group'] = group
                photo_dict['similar_group_size'] = group_size
                photo_dict['similar_index'] = index

        items.append(photo_dict)

    result = {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages
    }

    # Cache result. Past their 30 seconds entries are no use, and a page can be 200 photos.
    now = _time.time()
    # A copy of the items: the video worker can clear these from its own thread
    for k, ts in list(list_photos._cache_ts.items()):
        if now - ts >= 30:
            list_photos._cache.pop(k, None)
            list_photos._cache_ts.pop(k, None)
    list_photos._cache[cache_key] = result
    list_photos._cache_ts[cache_key] = now

    return result


class BatchPreviewRequest(BaseModel):
    """Batch preview request schema"""
    photo_ids: List[str]
    size: str = "web"


@router.post("/photos/batch-preview")
async def batch_preview_photos(
    request: BatchPreviewRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    current_staff=Depends(get_current_staff)
):
    """Get photo preview URLs in batch - optimized for CompanyCam photos

    Args:
        photo_ids: List of photo UUIDs
        size: Image size - 'thumbnail' (250px), 'web' (400px), or 'original' (full size)

    Returns:
        Dictionary mapping photo_id to preview URL
        {photo_id: url, ...}
    """
    from app.core.cache import get_cache

    result = {}
    cache = get_cache()

    # Convert photo_ids to UUIDs
    from uuid import UUID as UUIDType
    photo_uuid_ids = []
    for photo_id in request.photo_ids:
        try:
            photo_uuid_ids.append(UUIDType(photo_id))
        except (ValueError, TypeError):
            logger.warning(f"Invalid photo ID format: {photo_id}")
            continue

    if not photo_uuid_ids:
        return result

    require_photos(service.session, current_staff, photo_uuid_ids)

    # Get all photos from database in a single query (optimized - no N+1 problem)
    photos = service.photo_repo.find_by_ids(photo_uuid_ids)
    photos_by_id = {str(photo.id): photo for photo in photos}

        # Collect CompanyCam photo IDs for batch processing
    companycam_photo_ids = []
    for photo in photos:
        if photo.source == 'companycam' and photo.external_id:
            try:
                companycam_photo_ids.append((str(photo.id), int(photo.external_id)))
            except (ValueError, TypeError):
                logger.warning(f"Invalid external_id for photo {photo.id}: {photo.external_id}")

    # Batch fetch CompanyCam photo URLs
    if companycam_photo_ids:
        from app.core.config import settings

        from ..integrations.companycam.client import CompanyCamClient

        if not settings.ENABLE_INTEGRATIONS or not settings.COMPANYCAM_API_KEY:
            logger.error("CompanyCam integration disabled or API key missing")
        else:
            try:
                companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)

                # Get only the external IDs
                external_ids = [ext_id for _, ext_id in companycam_photo_ids]

                # Batch fetch photo data
                photos_data = await companycam_client.get_photos_batch(external_ids)

                # Process each photo
                for photo_id, external_id in companycam_photo_ids:
                    photo_data = photos_data.get(external_id)
                    if not photo_data:
                        continue

                    # Extract URLs from response
                    photo_url = None
                    size_url = None

                    if 'uris' in photo_data:
                        uris = photo_data['uris']
                        if isinstance(uris, list):
                            for uri_item in uris:
                                if isinstance(uri_item, dict):
                                    uri_type = uri_item.get('type')
                                    uri_value = uri_item.get('uri') or uri_item.get('url')

                                    # Cache all size URLs
                                    if uri_type and uri_value:
                                        cache_key = f"companycam:photo:url:{external_id}:{uri_type}"
                                        await cache.set(cache_key, uri_value, ttl=86400)

                                    # Get requested size
                                    if uri_type == request.size:
                                        size_url = uri_value
                                    elif uri_type == 'original' and not photo_url:
                                        photo_url = uri_value

                    # Use size-specific URL if available, otherwise fallback to original
                    result[photo_id] = size_url or photo_url

                    # Cache the URL
                    if result[photo_id]:
                        cache_key = f"companycam:photo:url:{external_id}"
                        await cache.set(cache_key, result[photo_id], ttl=86400)

            except Exception as e:
                logger.error(f"Failed to batch fetch CompanyCam photos: {e}")

    # Handle local/cloud storage photos
    for photo_id, photo in photos_by_id.items():
        if photo_id in result:
            continue

        if photo.source != 'companycam':
            # For local storage, return the preview endpoint URL
            result[photo_id] = f"/api/water-mitigation/photos/{photo_id}/preview?size={request.size}"

    return result


def _write_preview_cache(cache_file: Path, data: bytes) -> None:
    """Write a preview cache file atomically (temp file then rename)."""
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    tmp_file = cache_file.with_suffix('.tmp')
    tmp_file.write_bytes(data)
    tmp_file.rename(cache_file)


# A gallery page asks for its thumbnails all at once. Decoding them in parallel
# on this small server spikes memory and starves every other request.
_preview_render_slots = threading.BoundedSemaphore(3)

# The same burst on the way in: a cold preview holds its whole original in memory
# from download to render. Waiting here takes no thread, so an upload doesn't
# queue behind a page of thumbnails for one.
_preview_download_slots = asyncio.Semaphore(4)


def _read_photo_and_release(service: WaterMitigationService, photo_id: UUID):
    """Read a photo record and hand its DB connection straight back.

    Previews and downloads need nothing more from the DB, but the request's session
    would keep the connection through the seconds spent on storage, and a page of
    thumbnails drains the pool that way. Call this on a worker thread: waiting for a
    connection on the event loop stops the very requests that could hand one back.
    """
    try:
        return service.photo_repo.get_by_id(str(photo_id))
    finally:
        service.session.close()


def _original_as_jpeg(photo_id, storage_provider, storage_file_id, file_path) -> bytes:
    """A HEIC stored before uploads were converted, shown as the JPEG a browser can use.
    Converting costs seconds and 100MB+, so the result stays on disk. Worker thread only."""
    from app.core.config import settings

    from ..storage.factory import StorageFactory
    from ..storage.optimization import heic_to_jpeg

    cache_file = Path(settings.STORAGE_BASE_DIR) / ".cache" / "previews" / "heic" / f"{photo_id}.jpg"
    if cache_file.exists():
        return cache_file.read_bytes()

    local = Path(file_path or '')
    if local.is_absolute() and local.exists():
        data = local.read_bytes()
    else:
        data = StorageFactory.get_instance(storage_provider or None).download(storage_file_id or file_path)
    with _preview_render_slots:
        jpeg = heic_to_jpeg(data)
    try:
        _write_preview_cache(cache_file, jpeg)
    except OSError as e:
        logger.warning(f"Failed to cache converted HEIC {photo_id}: {e}")
    return jpeg


def _render_preview_and_cache(source, max_size, quality, cache_file: Path, photo_id) -> bytes:
    """Optimize an image to WebP and save it to the preview disk cache.

    Runs on a worker thread: PIL decode/encode and the file reads/writes are
    blocking and would otherwise stall the single event loop worker.
    `source` is the raw image bytes or a Path to read them from.
    """
    import io

    from ..storage.optimization import ImageOptimizer

    data = source.read_bytes() if isinstance(source, Path) else source
    optimizer = ImageOptimizer()
    with _preview_render_slots:
        optimized_file, metadata = optimizer.optimize(
            io.BytesIO(data),
            max_size=max_size,
            quality=quality,
            format='WebP',
            preserve_exif=False
        )
        optimized_bytes = optimized_file.read()

    try:
        _write_preview_cache(cache_file, optimized_bytes)
        logger.debug(
            f"Cached preview for photo {photo_id}: "
            f"{metadata.get('compression_ratio', '0%')} reduction"
        )
    except Exception as cache_err:
        logger.warning(f"Failed to cache preview for {photo_id}: {cache_err}")

    return optimized_bytes


@router.get("/photos/{photo_id}/preview")
async def preview_photo(
    photo_id: UUID,
    request: Request,
    size: Optional[str] = Query("web", description="Image size: thumbnail, web, or original"),
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Get photo preview - supports CompanyCam, local, and cloud storage. For a video,
    its poster, or at size=original the video itself.

    Args:
        photo_id: Photo UUID
        size: Image size - 'thumbnail' (250px), 'web' (400px), or 'original' (full size)
    """
    import asyncio
    import base64

    from app.core.cache import get_cache

    photo = await asyncio.to_thread(_read_photo_and_release, service, photo_id)

    if photo is None:
        logger.warning(f"Photo not found in database for ID: {photo_id}")
        raise HTTPException(status_code=404, detail="Photo not found")

    # Extract photo properties
    source = photo.get('source') if isinstance(photo, dict) else photo.source
    external_id = photo.get('external_id') if isinstance(photo, dict) else photo.external_id
    storage_provider = photo.get('storage_provider') if isinstance(photo, dict) else photo.storage_provider
    file_path = photo.get('file_path') if isinstance(photo, dict) else photo.file_path
    mime_type = photo.get('mime_type') if isinstance(photo, dict) else photo.mime_type
    media_type = mime_type or 'image/jpeg'

    if is_video(media_type):
        from app.domains.file.video_service import OWNER_WM_PHOTO, poster_response, video_response
        if size == 'original':
            return await asyncio.to_thread(video_response, request, OWNER_WM_PHOTO, str(photo_id))
        return await asyncio.to_thread(poster_response, OWNER_WM_PHOTO, str(photo_id))

    if is_heic(media_type) and size == 'original':
        try:
            jpeg = await asyncio.to_thread(
                _original_as_jpeg,
                photo_id,
                storage_provider,
                photo.get('storage_file_id') if isinstance(photo, dict) else photo.storage_file_id,
                file_path,
            )
            return Response(
                content=jpeg,
                media_type='image/jpeg',
                headers={"Content-Disposition": "inline", "Cache-Control": "public, max-age=604800, immutable"},
            )
        except Exception as e:
            # Stored as WebP by the storage provider's own optimizer: served as it is below
            logger.info(f"Photo {photo_id} marked HEIC isn't convertible: {e}")

    # Handle CompanyCam photos - proxy the image to avoid CORS issues
    if source == 'companycam' and external_id:
        # CDN URLs saved on the record need no CompanyCam API call (2-3s per photo)
        if size == 'thumbnail':
            stored_url = photo.get('storage_thumbnail_url') if isinstance(photo, dict) else photo.storage_thumbnail_url
        elif size == 'web':
            stored_url = photo.get('storage_web_url') if isinstance(photo, dict) else photo.storage_web_url
        else:
            stored_url = None
        if stored_url and stored_url.startswith('http'):
            from fastapi.responses import RedirectResponse
            return RedirectResponse(
                url=stored_url,
                status_code=302,
                headers={
                    "Cache-Control": "public, max-age=86400"
                }
            )

        try:
            import io


            from app.core.config import settings

            from ..integrations.companycam.client import CompanyCamClient

            if not settings.ENABLE_INTEGRATIONS or not settings.COMPANYCAM_API_KEY:
                logger.error(f"CompanyCam integration disabled or API key missing for photo {photo_id}")
                raise HTTPException(status_code=503, detail="CompanyCam integration not available")

            cache = get_cache()
            
            # Check cache for photo bytes first (fastest)
            cache_key_bytes = f"companycam:photo:bytes:{external_id}:{size}"
            cached_bytes = await cache.get(cache_key_bytes)
            
            if cached_bytes:
                try:
                    photo_bytes = base64.b64decode(cached_bytes)
                    logger.debug(f"Serving cached photo bytes for {external_id} (size: {size})")
                    return Response(
                        content=photo_bytes,
                        media_type=media_type,
                        headers={
                            "Content-Disposition": "inline",
                            "Cache-Control": "public, max-age=86400"  # Cache for 24 hours
                        }
                    )
                except Exception as e:
                    logger.warning(f"Failed to decode cached photo bytes: {e}")

            # Check cache for photo URL
            cache_key_url = f"companycam:photo:url:{external_id}"
            photo_url = await cache.get(cache_key_url)
            
            # If not cached, get from API or use file_path if it's a URL
            if not photo_url:
                # Try using file_path if it's a CompanyCam URL
                if file_path and file_path.startswith('https://img.companycam.com'):
                    photo_url = file_path
                    logger.debug(f"Using stored photo URL from file_path for {external_id}")
                else:
                    # Get from CompanyCam API
                    companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
                    # get_photo_url uses a sync httpx.Client - keep it off the event loop
                    photo_url = await asyncio.to_thread(
                        companycam_client.get_photo_url, external_id
                    )

                    if photo_url:
                        # Cache the URL for 24 hours
                        await cache.set(cache_key_url, photo_url, ttl=86400)
                    else:
                        logger.error(f"Failed to get CompanyCam URL for external_id: {external_id}")
                        raise HTTPException(status_code=404, detail="CompanyCam photo URL not found")
            else:
                logger.debug(f"Using cached photo URL for {external_id}")

            # Try to get size-specific URL from CompanyCam CDN (faster than proxying)
            # Check if we have size-specific URL cached
            cache_key_size_url = f"companycam:photo:url:{external_id}:{size}"
            size_url = await cache.get(cache_key_size_url)
            
            if not size_url:
                # Try to get size-specific URL from API
                companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
                try:
                    photo_data = await companycam_client.get_photo(int(external_id))
                    backfill_thumb = None
                    backfill_web = None
                    if 'uris' in photo_data:
                        uris = photo_data['uris']
                        # Handle dict format: {original: url, large: url, thumbnail: url}
                        if isinstance(uris, dict):
                            size_url = uris.get(size) or uris.get('original') or uris.get('large')
                            backfill_thumb = uris.get('thumbnail')
                            backfill_web = uris.get('web')
                            if size_url:
                                await cache.set(cache_key_size_url, size_url, ttl=86400)
                                logger.debug(f"Using {size} size URL (dict) for {external_id}")
                        # Handle list format: [{type: 'original', uri: url}, ...]
                        elif isinstance(uris, list):
                            for uri_item in uris:
                                if isinstance(uri_item, dict):
                                    uri_type = uri_item.get('type') or uri_item.get('size')
                                    uri_value = uri_item.get('uri') or uri_item.get('url')
                                    if uri_type == 'thumbnail':
                                        backfill_thumb = uri_value
                                    elif uri_type == 'web':
                                        backfill_web = uri_value
                                    if uri_type == size:
                                        size_url = uri_value
                                        if size_url:
                                            await cache.set(cache_key_size_url, size_url, ttl=86400)
                                            logger.debug(f"Using {size} size URL (list) for {external_id}")
                            # If original not found, try to get the largest available
                            if not size_url and size == 'original':
                                for uri_item in uris:
                                    if isinstance(uri_item, dict):
                                        uri_type = uri_item.get('type') or uri_item.get('size')
                                        if uri_type in ('original', 'large', 'full'):
                                            size_url = uri_item.get('uri') or uri_item.get('url')
                                            if size_url:
                                                await cache.set(cache_key_size_url, size_url, ttl=86400)
                                                logger.debug(f"Using {uri_type} size URL as fallback for {external_id}")
                                                break

                    # Backfill DB: persist CDN URLs so future requests skip API entirely
                    if backfill_thumb or backfill_web:
                        try:
                            from app.domains.water_mitigation.models import WMPhoto
                            from app.core.database_factory import get_database
                            db = get_database()
                            with db.get_session() as backfill_session:
                                db_photo = backfill_session.query(WMPhoto).filter(
                                    WMPhoto.id == photo_id
                                ).first()
                                if db_photo:
                                    if backfill_thumb and not db_photo.storage_thumbnail_url:
                                        db_photo.storage_thumbnail_url = backfill_thumb
                                    if backfill_web and not getattr(db_photo, 'storage_web_url', None):
                                        db_photo.storage_web_url = backfill_web
                                    backfill_session.commit()
                                    logger.info(f"Backfilled CDN URLs for photo {photo_id}")
                        except Exception as bf_err:
                            logger.warning(f"CDN URL backfill failed for {photo_id}: {bf_err}")

                except Exception as e:
                    logger.warning(f"Failed to get size-specific URL: {e}")
            
            # If we have a size-specific URL, redirect directly (faster)
            if size_url:
                from fastapi.responses import RedirectResponse
                return RedirectResponse(
                    url=size_url,
                    status_code=302,
                    headers={
                        "Cache-Control": "public, max-age=86400"
                    }
                )

            # Fallback: proxy through server using default photo_url
            logger.info(f"Proxying CompanyCam photo {external_id} from URL: {photo_url}")
            companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
            photo_bytes = await companycam_client.download_photo(photo_url)

            # Cache photo bytes for 24 hours
            try:
                await cache.set(
                    cache_key_bytes,
                    base64.b64encode(photo_bytes).decode('utf-8'),
                    ttl=86400
                )
            except Exception as e:
                logger.warning(f"Failed to cache photo bytes: {e}")

            # Return image as streaming response
            return Response(
                content=photo_bytes,
                media_type=media_type,
                headers={
                    "Content-Disposition": "inline",
                    "Cache-Control": "public, max-age=86400"
                }
            )

        except ImportError:
            logger.error(f"CompanyCam integration not available for photo {photo_id}")
            raise HTTPException(status_code=503, detail="CompanyCam integration not available")
        except Exception as e:
            logger.error(f"Failed to proxy CompanyCam photo for {photo_id}: {e}")
            raise HTTPException(status_code=500, detail=f"Failed to access CompanyCam photo: {str(e)}")

    # Handle cloud storage (Google Drive, GCS, S3, etc.)
    if storage_provider and storage_provider != 'local':
        try:
            import io


            from ..storage.factory import StorageFactory
            storage = StorageFactory.get_instance(storage_provider)

            # For Google Drive and GCS: download and proxy through backend
            # (Shared Drive / private GCS files aren't publicly accessible;
            #  GCS signed URL generation requires IAM signing which may not be
            #  available on non-GCP hosting like Render)
            # B2 goes through here for web/thumbnail only: its signed URL points
            # at the full-size object and changes on every request, so without
            # this each grid thumbnail is a fresh 1-3MB download from B2.
            storage_file_id = photo.get('storage_file_id') if isinstance(photo, dict) else photo.storage_file_id
            if storage_provider in ('gdrive', 'gcs', 'b2') and hasattr(storage, 'download') and storage_file_id:
                import asyncio

                from app.core.config import settings as app_settings_cache
                cache_base_dir = Path(app_settings_cache.STORAGE_BASE_DIR) / ".cache" / "previews"

                # Optimize + disk-cache web/thumbnail sizes, same as the local
                # storage path below — otherwise every grid thumbnail and every
                # detail-modal open re-downloads the full original from GCS.
                if size in ("thumbnail", "web") and media_type.startswith('image/'):
                    max_size = (250, 250) if size == "thumbnail" else (800, 800)
                    quality = 80 if size == "thumbnail" else 85

                    cache_dir = cache_base_dir / size
                    cache_file = cache_dir / f"{photo_id}.webp"

                    if cache_file.exists():
                        return FileResponse(
                            path=str(cache_file),
                            media_type='image/webp',
                            headers={
                                "Content-Disposition": "inline",
                                "Cache-Control": "public, max-age=604800, immutable",
                            }
                        )

                    try:
                        async with _preview_download_slots:
                            photo_bytes = await asyncio.to_thread(storage.download, storage_file_id)
                            optimized_bytes = await asyncio.to_thread(
                                _render_preview_and_cache,
                                photo_bytes, max_size, quality, cache_file, photo_id,
                            )

                        return Response(
                            content=optimized_bytes,
                            media_type='image/webp',
                            headers={
                                "Content-Disposition": "inline",
                                "Cache-Control": "public, max-age=604800, immutable",
                            }
                        )
                    except Exception as e:
                        logger.warning(f"Cloud image optimization failed for photo {photo_id}: {e}, serving original")
                        # Fall through to unoptimized original below

            # Crops used to be stored labelled application/pdf, and a browser won't
            # show that in an <img> from B2's address: those need the type set here.
            if (storage_provider in ('gdrive', 'gcs') or source == 'cropped') and hasattr(storage, 'download') and storage_file_id:
                # size=original: cache the raw downloaded bytes too, so
                # reopening the same photo's detail modal doesn't re-hit GCS.
                original_cache_dir = cache_base_dir / "original"
                original_cache_file = original_cache_dir / str(photo_id)

                if original_cache_file.exists():
                    return FileResponse(
                        path=str(original_cache_file),
                        media_type=media_type,
                        headers={
                            "Content-Disposition": "inline",
                            "Cache-Control": "public, max-age=86400"
                        }
                    )

                photo_bytes = await asyncio.to_thread(storage.download, storage_file_id)

                try:
                    await asyncio.to_thread(
                        _write_preview_cache, original_cache_file, photo_bytes
                    )
                except Exception as cache_err:
                    logger.warning(f"Failed to cache GCS original for {photo_id}: {cache_err}")

                return Response(
                    content=photo_bytes,
                    media_type=media_type,
                    headers={
                        "Content-Disposition": "inline",
                        "Cache-Control": "public, max-age=86400"
                    }
                )

            # For other cloud providers (S3, Azure, etc.): redirect to signed URL
            from fastapi.responses import RedirectResponse
            # get_url does a network existence check (e.g. B2 HEAD) - run off the loop
            signed_url = await asyncio.to_thread(storage.get_url, file_path, expires_in=3600)
            return RedirectResponse(url=signed_url, status_code=302)
        except Exception as e:
            logger.error(f"Failed to serve cloud storage photo {photo_id}: {e}")
            raise HTTPException(status_code=500, detail=f"Failed to access photo: {str(e)}")

    # Handle local storage - optimize and serve file
    local_file_path = Path(file_path)
    if not local_file_path.exists():
        # Try with STORAGE_BASE_DIR prefix (file_path is relative to storage root)
        from app.core.config import settings as app_settings
        local_file_path = Path(app_settings.STORAGE_BASE_DIR) / file_path
    if not local_file_path.exists():
        # Fallback: try cloud storage using configured provider (e.g. gdrive in production)
        storage_file_id = photo.get('storage_file_id') if isinstance(photo, dict) else getattr(photo, 'storage_file_id', None)
        if storage_file_id:
            try:
                import io


                from ..storage.factory import StorageFactory
                from app.core.config import settings as app_settings_cs
                configured_provider = app_settings_cs.STORAGE_PROVIDER.lower()
                if configured_provider != 'local':
                    import asyncio as _aio
                    logger.info(f"Local file missing for photo {photo_id}, trying {configured_provider} with file_id {storage_file_id}")
                    storage = StorageFactory.get_instance(configured_provider)
                    if hasattr(storage, 'download'):
                        photo_bytes = await _aio.to_thread(storage.download, storage_file_id)
                        return Response(
                            content=photo_bytes,
                            media_type=media_type,
                            headers={
                                "Content-Disposition": "inline",
                                "Cache-Control": "public, max-age=86400"
                            }
                        )
            except Exception as cs_err:
                logger.warning(f"Cloud storage fallback failed for photo {photo_id}: {cs_err}")

        logger.error(f"Local file not found for photo {photo_id}: {file_path}")
        raise HTTPException(status_code=404, detail="Photo file not found on disk")

    # Optimize image for web/thumbnail sizes with disk cache
    if size in ("thumbnail", "web") and media_type.startswith('image/'):
        try:
            # Determine target size
            max_size = (250, 250) if size == "thumbnail" else (800, 800)
            quality = 80 if size == "thumbnail" else 85

            # Build disk cache path: .cache/previews/<size>/<photo_id>.webp
            cache_dir = local_file_path.parent / ".cache" / "previews" / size
            cache_file = cache_dir / f"{photo_id}.webp"

            # Check disk cache first - skip optimization entirely if cached
            if cache_file.exists():
                # Validate cache is newer than original
                if cache_file.stat().st_mtime >= local_file_path.stat().st_mtime:
                    return FileResponse(
                        path=str(cache_file),
                        media_type='image/webp',
                        headers={
                            "Content-Disposition": "inline",
                            "Cache-Control": "public, max-age=604800, immutable",
                        }
                    )

            # Cache miss - read, optimize and save to disk on a worker thread
            optimized_bytes = await asyncio.to_thread(
                _render_preview_and_cache,
                local_file_path, max_size, quality, cache_file, photo_id,
            )

            return Response(
                content=optimized_bytes,
                media_type='image/webp',
                headers={
                    "Content-Disposition": "inline",
                    "Cache-Control": "public, max-age=604800, immutable",
                }
            )
        except Exception as e:
            logger.warning(f"Image optimization failed for photo {photo_id}: {e}, serving original")
            # Fallback to original file

    return FileResponse(
        path=str(local_file_path),
        media_type=media_type,
        headers={
            "Content-Disposition": "inline",
            "Cache-Control": "public, max-age=3600"
        }
    )


@router.api_route("/photos/{photo_id}/video", methods=["GET", "HEAD"])
def play_video(photo_id: UUID, request: Request):
    """A job's video for a <video> element, which can't send a token and asks for
    ranges of it. Open like the photo preview above it."""
    from app.domains.file.video_service import OWNER_WM_PHOTO, video_response

    return video_response(request, OWNER_WM_PHOTO, str(photo_id))


@router.get("/photos/{photo_id}/download")
async def download_photo(
    photo_id: UUID,
    request: Request,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Download photo as attachment (original quality)"""
    import asyncio
    import io

    photo = await asyncio.to_thread(_read_photo_and_release, service, photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="Photo not found")

    if is_video(photo.get('mime_type') if isinstance(photo, dict) else photo.mime_type):
        from app.domains.file.video_service import OWNER_WM_PHOTO, download_response
        return await asyncio.to_thread(download_response, request, OWNER_WM_PHOTO, str(photo_id))

    source = photo.get('source') if isinstance(photo, dict) else photo.source
    external_id = photo.get('external_id') if isinstance(photo, dict) else photo.external_id
    storage_provider = photo.get('storage_provider') if isinstance(photo, dict) else photo.storage_provider
    file_path = photo.get('file_path') if isinstance(photo, dict) else photo.file_path
    mime_type = photo.get('mime_type') if isinstance(photo, dict) else photo.mime_type
    original_filename = photo.get('original_filename') if isinstance(photo, dict) else photo.original_filename
    media_type = mime_type or 'image/jpeg'
    safe_filename = original_filename or f"photo_{photo_id}.jpg"

    # CompanyCam photos
    if source == 'companycam' and external_id:
        try:
            from app.core.config import settings
            from ..integrations.companycam.client import CompanyCamClient

            if not settings.ENABLE_INTEGRATIONS or not settings.COMPANYCAM_API_KEY:
                raise HTTPException(status_code=503, detail="CompanyCam integration not available")

            companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
            photo_url = file_path if file_path and file_path.startswith('https://') else None
            if not photo_url:
                # get_photo_url uses a sync httpx.Client - keep it off the event loop
                photo_url = await asyncio.to_thread(
                    companycam_client.get_photo_url, external_id
                )
            if not photo_url:
                raise HTTPException(status_code=404, detail="CompanyCam photo URL not found")

            photo_bytes = await companycam_client.download_photo(photo_url)
            return Response(
                content=photo_bytes,
                media_type=media_type,
                headers={"Content-Disposition": f'attachment; filename="{safe_filename}"'}
            )
        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"Failed to download CompanyCam photo {photo_id}: {e}")
            raise HTTPException(status_code=500, detail=f"Failed to download photo")

    # Cloud storage
    if storage_provider and storage_provider != 'local':
        try:
            import asyncio

            from ..storage.factory import StorageFactory
            storage = StorageFactory.get_instance(storage_provider)
            storage_file_id = photo.get('storage_file_id') if isinstance(photo, dict) else photo.storage_file_id
            if storage_file_id and hasattr(storage, 'download'):
                photo_bytes = await asyncio.to_thread(storage.download, storage_file_id)
                return Response(
                    content=photo_bytes,
                    media_type=media_type,
                    headers={"Content-Disposition": f'attachment; filename="{safe_filename}"'}
                )
        except Exception as e:
            logger.error(f"Failed to download cloud photo {photo_id}: {e}")
            raise HTTPException(status_code=500, detail="Failed to download photo")

    # Local storage
    local_file_path = Path(file_path)
    if not local_file_path.exists():
        from app.core.config import settings as app_settings
        local_file_path = Path(app_settings.STORAGE_BASE_DIR) / file_path
    if not local_file_path.exists():
        # Fallback to cloud storage
        import asyncio

        storage_file_id = photo.get('storage_file_id') if isinstance(photo, dict) else getattr(photo, 'storage_file_id', None)
        if storage_file_id:
            try:
                from ..storage.factory import StorageFactory
                from app.core.config import settings as app_settings_cs
                configured_provider = app_settings_cs.STORAGE_PROVIDER.lower()
                if configured_provider != 'local':
                    storage = StorageFactory.get_instance(configured_provider)
                    if hasattr(storage, 'download'):
                        photo_bytes = await asyncio.to_thread(storage.download, storage_file_id)
                        return Response(
                            content=photo_bytes,
                            media_type=media_type,
                            headers={"Content-Disposition": f'attachment; filename="{safe_filename}"'}
                        )
            except Exception:
                pass
        raise HTTPException(status_code=404, detail="Photo file not found")

    return FileResponse(
        path=str(local_file_path),
        media_type=media_type,
        filename=safe_filename,
        headers={"Content-Disposition": f'attachment; filename="{safe_filename}"'}
    )


# What storage keeps of a photo at most: it shrinks anything larger when saving.
STORED_PHOTO_PX = 1920


def _companycam_original(external_id: str) -> Optional[bytes]:
    """The photo as CompanyCam holds it: of 48 sampled on 2026-11-02, 17 were 2880px
    where storage keeps 1920. None if it can't hand it over: storage's copy still crops."""
    from app.core.config import settings

    from ..integrations.companycam.client import CompanyCamClient

    if not settings.ENABLE_INTEGRATIONS or not settings.COMPANYCAM_API_KEY:
        return None
    try:
        client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
        url = client.get_photo_url(external_id)
        return asyncio.run(client.download_photo(url)) if url else None
    except Exception as e:
        logger.warning(f"No CompanyCam original for photo {external_id}: {e}")
        return None


def _stored_photo_bytes(photo: dict) -> bytes:
    """A photo's file as storage holds it, wherever that is."""
    from app.common.utils.storage_helpers import download_from_storage
    from app.core.config import settings

    file_path = photo.get('file_path') or ''
    for local in (Path(file_path), Path(settings.STORAGE_BASE_DIR) / file_path):
        if file_path and local.is_file():
            return local.read_bytes()
    return download_from_storage(
        photo.get('storage_file_id') or file_path, photo.get('storage_provider'), max_bytes=30 * MIB
    )


def _load_photo_to_crop(photo: dict, original: Optional[bytes]):
    """The photo with the most pixels there are to crop. CompanyCam's answer counts
    only at storage's size or more: with no original on offer it can send a thumbnail."""
    import io

    from app.common.services.pdf_service import load_photo_to_crop

    if original:
        try:
            img = load_photo_to_crop(io.BytesIO(original))
            if max(img.size) >= STORED_PHOTO_PX:
                return img
            img.close()
        except Exception as e:
            logger.info(f"Cropping storage's copy instead of the CompanyCam original: {e}")
    return load_photo_to_crop(io.BytesIO(_stored_photo_bytes(photo)))


def _cropped_file_name(source_name: Optional[str], taken: set) -> str:
    """"IMG_2041.jpg" -> "IMG_2041_cropped.jpg", then "_cropped_2" for the next crop
    of it. A crop of a crop stays one "_cropped"."""
    stem = re.sub(r'_cropped(_\d+)?$', '', Path(source_name or '').stem)
    stem = re.sub(r'^(cropped_)+', '', stem)  # Crops were all "cropped_cropped.jpg" once
    if not stem or stem == 'cropped':
        stem = 'photo'
    name = f"{stem}_cropped.jpg"
    copy = 2
    while name in taken:
        name = f"{stem}_cropped_{copy}.jpg"
        copy += 1
    return name


@router.post("/photos/{photo_id}/perspective-crop", dependencies=[_photo_access])
def perspective_crop_photo(
    photo_id: UUID,
    request: PerspectiveCropRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Apply perspective crop to a photo and save as a new photo.

    Takes 4 corner points (in ratio 0-1) and applies perspective transform
    to create a cropped, corrected version of the photo.
    Returns the new photo data.
    """
    from app.common.services.document_resources import document_guard
    from app.common.services.pdf_service import cropped_photo_jpeg
    from app.common.utils.storage_helpers import upload_bytes_to_storage

    photo = service.photo_repo.get_by_id(str(photo_id))
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    photo_dict = service.photo_repo._convert_to_dict(photo)
    job_id = photo_dict.get('job_id', '')

    original = None
    if photo_dict.get('source') == 'companycam' and photo_dict.get('external_id'):
        original = _companycam_original(photo_dict['external_id'])

    points = [{"x": p.x, "y": p.y} for p in request.points]
    try:
        with document_guard():
            img = _load_photo_to_crop(photo_dict, original)
            try:
                cropped_bytes = cropped_photo_jpeg(img, points, request.scan_effect)
            finally:
                img.close()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Photo file not found")
    except DocumentResourceError as e:
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})

    taken = {
        name for (name,) in service.session.query(WMPhoto.file_name).filter(
            WMPhoto.job_id == UUID(str(job_id)), WMPhoto.source == 'cropped'
        )
    }
    cropped_filename = _cropped_file_name(photo_dict.get('file_name'), taken)

    # Not optimized: that would shrink a crop from a larger original back to 1920px
    # as a WebP
    storage_info = upload_bytes_to_storage(
        file_bytes=cropped_bytes,
        filename=cropped_filename,
        context="water-mitigation",
        context_id=str(job_id),
        category="photos",
        content_type="image/jpeg",
        optimize=False,
    )

    # Create new photo record, filed with the photo it came from
    new_photo_data = {
        "job_id": str(job_id),
        "file_path": storage_info["file_path"],
        "file_name": cropped_filename,
        "mime_type": "image/jpeg",
        "file_type": "photo",
        "file_size": storage_info["file_size"],
        "source": "cropped",
        "category": photo_dict.get('category') or '',
        "title": photo_dict.get('title'),
        "captured_date": photo_dict.get('captured_date'),
        "location_level": photo_dict.get('location_level'),
        "location_room": photo_dict.get('location_room'),
        "storage_provider": storage_info.get("storage_provider"),
        "storage_file_id": storage_info.get("storage_file_id"),
    }
    new_photo = service.photo_repo.create(new_photo_data)
    db.commit()
    _invalidate_photo_list_cache()

    new_photo_dict = service.photo_repo._convert_to_dict(new_photo)

    # Return preview URL
    base_url = "/api/water-mitigation"
    new_photo_dict['preview_url'] = f"{base_url}/photos/{new_photo_dict['id']}/preview?size=web"
    new_photo_dict['thumbnail_url'] = f"{base_url}/photos/{new_photo_dict['id']}/preview?size=thumbnail"

    return new_photo_dict


@router.patch("/photos/{photo_id}/category", dependencies=[_photo_access])
def update_photo_category(
    photo_id: UUID,
    category: str = Query(None),
    category_form: Optional[str] = Form(None),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update photo category (accepts query param or form field)"""
    # Support both query param and form data
    resolved_category = category or category_form
    if not resolved_category:
        raise HTTPException(status_code=400, detail="category is required")

    try:
        photo = service.photo_repo.get_by_id(str(photo_id))
        if not photo:
            raise HTTPException(status_code=404, detail="Photo not found")

        snapshots = service.snapshot_photo_categories([photo_id])

        # Update category
        updated = service.photo_repo.update(
            str(photo_id),
            {"category": resolved_category}
        )
        service.relocate_report_photos_for_category_change(
            snapshots, {str(photo_id): resolved_category}
        )

        db.commit()
        _invalidate_photo_list_cache()

        return service.photo_repo._convert_to_dict(updated)
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to update photo category: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class BulkUpdateCategoryRequest(BaseModel):
    """Bulk update category request schema"""
    photo_ids: List[str]
    category: Optional[str] = None


@router.post("/photos/bulk-update-category")
def bulk_update_category(
    request: BulkUpdateCategoryRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Bulk update photo categories (optimized single query)

    Args:
        request.photo_ids: List of photo IDs to update
        request.category: Category to set (None or empty string to clear)
    """
    photo_ids = request.photo_ids
    category = request.category
    require_photos(db, current_staff, photo_ids)
    try:
        # If category is None or empty, set to empty string to clear category
        category_value = category if category else ''

        snapshots = service.snapshot_photo_categories(photo_ids)

        # Use optimized bulk update (single UPDATE query)
        updated_count = service.photo_repo.bulk_update_category(
            photo_ids, category_value
        )
        service.relocate_report_photos_for_category_change(
            snapshots, {snap["photo_id"]: category_value for snap in snapshots}
        )

        db.commit()
        _invalidate_photo_list_cache()

        return {
            "updated_count": updated_count,
            "category": category_value
        }
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to bulk update categories: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class BulkSetCategoriesRequest(BaseModel):
    """Set different categories for multiple photos at once"""
    updates: List[Dict[str, str]]  # [{"photo_id": "...", "category": "..."}]


@router.post("/photos/bulk-set-categories")
def bulk_set_categories(
    request: BulkSetCategoriesRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    Set individual categories for multiple photos in a single request.
    Each item has its own photo_id and category.
    """
    from collections import defaultdict

    from .models import WMPhoto

    require_photos(db, current_staff, [item.get("photo_id") for item in request.updates])
    try:
        # Group photo IDs by category for batch updates
        by_category: dict = defaultdict(list)
        failed = 0
        for item in request.updates:
            photo_id = item.get("photo_id")
            category = item.get("category")
            if not photo_id or not category:
                failed += 1
                continue
            by_category[category].append(photo_id)

        new_categories = {
            str(pid): category for category, ids in by_category.items() for pid in ids
        }
        snapshots = service.snapshot_photo_categories(list(new_categories))

        # One UPDATE per distinct category
        applied = 0
        for category, ids in by_category.items():
            count = db.query(WMPhoto).filter(
                WMPhoto.id.in_(ids)
            ).update({"category": category}, synchronize_session='fetch')
            applied += count

        service.relocate_report_photos_for_category_change(snapshots, new_categories)

        db.commit()
        _invalidate_photo_list_cache()

        return {
            "applied": applied,
            "failed": failed,
        }
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to bulk set categories: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/photos/{photo_id}/location", dependencies=[_photo_access])
def update_photo_location(
    photo_id: UUID,
    body: PhotoLocationUpdate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update a photo's location tag (level + room).

    Either field may be omitted/None to clear it; fields not present in
    the request body are left unchanged.
    """
    try:
        photo = service.photo_repo.get_by_id(str(photo_id))
        if not photo:
            raise HTTPException(status_code=404, detail="Photo not found")

        update_data = body.model_dump(exclude_unset=True)
        if not update_data:
            raise HTTPException(status_code=400, detail="No fields provided")

        updated = service.photo_repo.update(str(photo_id), update_data)

        db.commit()
        _invalidate_photo_list_cache()

        return service.photo_repo._convert_to_dict(updated)
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to update photo location: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class BulkSetLocationItem(BaseModel):
    """One photo's location tag in a bulk set request.

    A field that is absent is left unchanged; a field sent as "" or null is
    cleared. Level and room are independent, so callers can bulk-set one
    without disturbing the other.
    """
    photo_id: UUID
    location_level: Optional[str] = None
    location_room: Optional[str] = None


class BulkSetLocationsRequest(BaseModel):
    """Set individual location tags for multiple photos at once"""
    updates: List[BulkSetLocationItem]


@router.post("/photos/bulk-set-locations")
def bulk_set_locations(
    request: BulkSetLocationsRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    Set individual location tags for multiple photos in a single request.
    Each item has its own photo_id and level/room (either may be omitted).
    """
    require_photos(db, current_staff, [item.photo_id for item in request.updates])
    try:
        applied = 0
        failed = 0
        for item in request.updates:
            # Only fields the caller actually sent are touched. An explicitly
            # sent "" or null clears that tag; an omitted field is left alone.
            sent = item.model_fields_set
            update_data = {}
            if "location_level" in sent:
                update_data["location_level"] = (item.location_level or "").strip() or None
            if "location_room" in sent:
                update_data["location_room"] = (item.location_room or "").strip() or None
            if not update_data:
                failed += 1
                continue
            updated = service.photo_repo.update(str(item.photo_id), update_data)
            if updated:
                applied += 1
            else:
                failed += 1

        db.commit()
        _invalidate_photo_list_cache()

        return {
            "applied": applied,
            "failed": failed,
        }
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to bulk set locations: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/jobs/{job_id}/photos/location-suggestions", dependencies=[_job_access])
def get_photo_location_suggestions(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Distinct room-name tags previously used on this job's photos, for autocomplete.

    Level suggestions aren't served here - the frontend sources those from
    the job's floor sketches (WMFloorSketch.floor_label) directly.
    """
    rooms = service.photo_repo.get_distinct_rooms_for_job(job_id)
    return {"rooms": rooms}


@router.get("/photos/duplicates")
def find_duplicate_photos(
    job_id: Optional[UUID] = Query(None, description="Job ID to check"),
    service: WaterMitigationService = Depends(get_wm_service),
    current_staff=Depends(get_current_staff)
):
    """Find duplicate photos by external_id"""
    if job_id:
        require_job(service.session, current_staff, job_id)
    scope = job_child_condition(service.session, current_staff, WMPhoto.job_id)
    try:
        duplicates = service.photo_repo.find_duplicates_by_external_id(job_id, scope=scope)
        return {
            "duplicate_count": len(duplicates),
            "duplicates": duplicates
        }
    except Exception as e:
        logger.error(f"Failed to find duplicates: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/photos/duplicates")
def delete_duplicate_photos(
    job_id: Optional[UUID] = Query(None, description="Job ID to clean"),
    dry_run: bool = Query(True, description="If true, only report"),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Delete duplicate photos, keeping the oldest one per external_id"""
    if job_id:
        require_job(db, current_staff, job_id)
    scope = job_child_condition(db, current_staff, WMPhoto.job_id)
    try:
        result = service.photo_repo.delete_duplicate_photos(job_id, dry_run, scope=scope)
        if not dry_run:
            db.commit()
        return result
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to delete duplicates: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/photos/bulk-update-date")
def bulk_update_date(
    request: BulkUpdateDateRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Bulk update photo captured dates

    Updates the date portion of captured_date while preserving the time.
    If captured_date is None, uses created_at time with the new date.

    Args:
        request.photo_ids: List of photo IDs to update
        request.new_date: New date to set (time will be preserved from existing data)
    """
    require_photos(db, current_staff, request.photo_ids)
    try:
        from app.domains.water_mitigation.models import WMPhoto

        # Fetch all photos in one query
        photo_ids_str = [str(pid) for pid in request.photo_ids]
        photos = db.query(WMPhoto).filter(
            WMPhoto.id.in_(photo_ids_str)
        ).all()

        # Compute new datetime for each photo and batch update
        for photo in photos:
            existing_dt = photo.captured_date or photo.created_at or datetime.min
            if isinstance(existing_dt, str):
                existing_dt = datetime.fromisoformat(existing_dt.replace('Z', '+00:00'))
            photo.captured_date = datetime.combine(
                request.new_date, existing_dt.time()
            )

        db.commit()

        return {
            "updated_count": len(photos),
            "photos": [service.photo_repo._convert_to_dict(p) for p in photos]
        }
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to bulk update dates: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.put(
    "/jobs/{job_id}/photos/bulk-update-dates-by-category",
    response_model=BulkUpdatePhotoDatesByCategoryResponse,
    dependencies=[_job_access]
)
def bulk_update_photo_dates_by_category(
    job_id: UUID,
    request: BulkUpdatePhotoDatesByCategoryRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """
    Bulk update photo dates based on category matching.

    Date mapping rules:
    - Day 2 category photos -> mitigation_start_date + 1 day
    - Day 3 category photos -> mitigation_end_date
    - All other categorized photos -> mitigation_start_date

    Photos without categories are not updated.
    """
    try:
        # Verify job exists
        job = service.job_repo.get_by_id(str(job_id))
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")

        # Call service method to perform bulk update
        result = service.bulk_update_photo_dates_by_category(
            job_id=job_id,
            start_date=request.mitigation_start_date,
            end_date=request.mitigation_end_date
        )

        # Commit the transaction
        db.commit()

        return result

    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to bulk update photo dates by category: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/photos/{photo_id}", dependencies=[_photo_access])
def delete_photo(
    photo_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Delete photo"""
    success = service.delete_photo(photo_id)
    if not success:
        raise HTTPException(status_code=404, detail="Photo not found")

    # Commit the transaction
    db.commit()

    _invalidate_photo_list_cache()

    return {"message": "Photo deleted successfully"}


def _invalidate_photo_list_cache():
    """Clear the in-memory photo list cache"""
    if hasattr(list_photos, '_cache'):
        list_photos._cache.clear()
        list_photos._cache_ts.clear()


@router.post("/photos/{photo_id}/trash", dependencies=[_photo_access])
def trash_photo(
    photo_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_user=Depends(get_current_user)
):
    """Move photo to trash (soft delete)"""
    success = service.trash_photo(photo_id, trashed_by_id=current_user.id, reason='manual')
    if not success:
        raise HTTPException(status_code=404, detail="Photo not found")

    db.commit()

    # Invalidate photo list cache so trashed photo disappears immediately
    _invalidate_photo_list_cache()

    return {"message": "Photo moved to trash"}


@router.post("/photos/bulk-trash")
def bulk_trash_photos(
    request: dict = Body(...),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_user=Depends(get_current_user)
):
    """Move multiple photos to trash in a single transaction"""
    photo_ids = request.get("photo_ids", [])
    if not photo_ids:
        raise HTTPException(status_code=400, detail="photo_ids is required")
    require_photos(db, current_user, photo_ids)

    trashed = 0
    not_found = 0
    for pid in photo_ids:
        try:
            photo_uuid = UUID(str(pid))
            success = service.trash_photo(photo_uuid, trashed_by_id=current_user.id, reason='manual')
            if success:
                trashed += 1
            else:
                not_found += 1
        except (ValueError, Exception) as e:
            logger.warning(f"Failed to trash photo {pid}: {e}")
            not_found += 1

    db.commit()
    _invalidate_photo_list_cache()

    return {"trashed": trashed, "not_found": not_found, "total": len(photo_ids)}


@router.post("/photos/{photo_id}/restore", dependencies=[_photo_access])
def restore_photo(
    photo_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Restore photo from trash"""
    success = service.restore_photo(photo_id)
    if not success:
        raise HTTPException(status_code=404, detail="Photo not found")

    db.commit()

    # Invalidate photo list cache so restored photo appears immediately
    _invalidate_photo_list_cache()

    return {"message": "Photo restored from trash"}


@router.get("/photos/trash")
def list_trashed_photos(
    job_id: Optional[UUID] = None,
    service: WaterMitigationService = Depends(get_wm_service),
    current_staff=Depends(get_current_staff)
):
    """List all trashed photos (optionally filtered by job)"""
    if job_id:
        require_job(service.session, current_staff, job_id)
    photos = service.list_trashed_photos(
        job_id=job_id,
        scope=job_child_condition(service.session, current_staff, WMPhoto.job_id)
    )
    return {"items": photos, "total": len(photos)}


@router.get("/photos/trash/stats")
def get_trash_stats(
    job_id: Optional[UUID] = None,
    service: WaterMitigationService = Depends(get_wm_service),
    current_staff=Depends(get_current_staff)
):
    """Get trash statistics (total count, expiring soon, retention policy)"""
    if job_id:
        require_job(service.session, current_staff, job_id)
    scope = job_child_condition(service.session, current_staff, WMPhoto.job_id)
    try:
        return service.get_trash_stats(job_id=job_id, scope=scope)
    except Exception as e:
        logger.error(f"Failed to get trash stats: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/photos/trash/cleanup")
def cleanup_trash(
    retention_days: int = 30,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Manually trigger cleanup of photos in trash for more than retention_days.
    Permanently deletes from cloud storage and database."""
    result = service.cleanup_expired_trash(
        retention_days=retention_days,
        scope=job_child_condition(db, current_staff, WMPhoto.job_id)
    )
    db.commit()
    return result


# CompanyCam project search endpoint
@router.get("/jobs/{job_id}/search-companycam-projects", dependencies=[_job_access])
async def search_companycam_projects(
    job_id: UUID,
    query: Optional[str] = Query(None, description="Search query (if not provided, uses job address)"),
    service: WaterMitigationService = Depends(get_wm_service)
):
    """
    Search CompanyCam projects by address to find matching project for this job.

    If no query is provided, uses the job's street address to search.
    Returns list of matching CompanyCam projects with address comparison scores.

    Args:
        job_id: Water mitigation job ID
        query: Optional search query (uses job address if not provided)

    Returns:
        List of matching CompanyCam projects with match scores
    """
    from app.domains.integrations.companycam.project_search import search_projects_by_address

    try:
        # Get the job to extract address
        job = service.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

        # Get job address - WM jobs use property_street, property_address fields
        if isinstance(job, dict):
            job_street = job.get('property_street') or job.get('property_address') or ''
            job_city = job.get('property_city') or ''
            job_state = job.get('property_state') or ''
            job_zipcode = job.get('property_zipcode') or ''
        else:
            job_street = getattr(job, 'property_street', '') or getattr(job, 'property_address', '') or ''
            job_city = getattr(job, 'property_city', '') or ''
            job_state = getattr(job, 'property_state', '') or ''
            job_zipcode = getattr(job, 'property_zipcode', '') or ''

        return await search_projects_by_address(job_street, job_city, job_state, job_zipcode, query)

    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to search CompanyCam projects: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


# CompanyCam photo date summary (for the "pick dates to import" step)
@router.get("/jobs/{job_id}/companycam-photo-dates", dependencies=[_job_access])
async def get_companycam_photo_dates(
    job_id: UUID,
    companycam_project_id: Optional[str] = Query(None, description="CompanyCam project ID override. Falls back to the job's linked project ID."),
    service: WaterMitigationService = Depends(get_wm_service),
):
    """
    Get a date-grouped summary of photos available in the linked CompanyCam
    project (counts only, no images downloaded). Used to let the user pick
    which dates to import before running sync-companycam-photos, instead of
    always importing everything.
    """
    from app.domains.integrations.companycam.client import CompanyCamProjectGone

    try:
        result = await service.get_companycam_photo_dates(
            job_id, companycam_project_id=companycam_project_id
        )
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except CompanyCamProjectGone as e:
        # The page offers to link another project on a 404
        raise HTTPException(status_code=404, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to fetch CompanyCam photo dates for job {job_id}: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


# CompanyCam sync endpoint
@router.post("/jobs/{job_id}/sync-companycam-photos", dependencies=[_job_access])
async def sync_companycam_photos(
    job_id: UUID,
    background_tasks: BackgroundTasks,
    companycam_project_id: Optional[str] = Query(None, description="CompanyCam project ID to sync from (will be saved to job if provided)"),
    selected_dates: Optional[str] = Query(None, description="Comma-separated ISO dates (YYYY-MM-DD) to restrict the sync to. Use 'unknown' for photos with no capture date. Omit to sync everything."),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """
    Manually sync photos from CompanyCam project to Water Mitigation job.

    This endpoint:
    - Starts a background task to fetch all photos from CompanyCam
    - Returns immediately with status 'started'
    - Poll GET /sync-companycam-photos/status for progress
    - If companycam_project_id is provided, it will be saved to the job
    - If selected_dates is provided, only photos captured on those dates are imported

    Use this when webhook sync fails or to force a full sync.

    Args:
        companycam_project_id: Optional CompanyCam project ID. If provided and job doesn't have one, it will be saved.
        selected_dates: Optional comma-separated list of dates to restrict the import to.

    Returns:
        Confirmation that sync has started
    """
    import json

    from app.core.cache import get_cache

    try:
        # Check if job exists
        job = service.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

        # Get existing project ID or use provided one
        existing_project_id = job.get('companycam_project_id') if isinstance(job, dict) else getattr(job, 'companycam_project_id', None)

        # Use provided project ID if given, otherwise use existing
        project_id_to_use = companycam_project_id or existing_project_id

        if not project_id_to_use:
            raise HTTPException(
                status_code=400,
                detail="No CompanyCam project ID provided and job has no project linked"
            )

        # If a new project ID was provided and it's different from existing, update the job
        if companycam_project_id and companycam_project_id != existing_project_id:
            job_update_data = JobUpdate(companycam_project_id=companycam_project_id)
            service.update_job(job_id, job_update_data)
            db.commit()
            logger.info(f"Updated job {job_id} with CompanyCam project ID: {companycam_project_id}")

        # Check if sync is already running
        cache = get_cache()
        sync_key = f"companycam_sync:{job_id}"
        status_json = await cache.get(sync_key)
        if status_json:
            try:
                status = json.loads(status_json)
                if status.get('status') == 'running':
                    return {
                        "success": False,
                        "message": "Sync already in progress",
                        "status": "running"
                    }
            except (json.JSONDecodeError, TypeError, KeyError) as e:
                logger.warning(f"Failed to parse sync status: {e}")

        # Parse comma-separated date filter, if provided
        selected_dates_list = None
        if selected_dates:
            selected_dates_list = [d.strip() for d in selected_dates.split(',') if d.strip()]

        # Set initial status
        await cache.set(sync_key, json.dumps({
            'status': 'running',
            'synced_count': 0,
            'skipped_existing': 0,
            'skipped_trashed': 0,
            'skipped_date_filtered': 0,
            'total_companycam': 0,
            'current_page': 0,
            'errors': [],
            'message': 'Starting sync...'
        }), ttl=3600)

        # Start background task (creates its own DB session)
        background_tasks.add_task(
            run_sync_in_background,
            job_id=job_id,
            selected_dates=selected_dates_list
        )

        return {
            "success": True,
            "message": "Sync started in background",
            "status": "running"
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to start CompanyCam sync for job {job_id}: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


def run_sync_in_background(job_id: UUID, selected_dates: Optional[List[str]] = None):
    """Background task to run CompanyCam sync (sync wrapper for async)"""
    import asyncio
    logger.info(f"Background sync task starting for job {job_id}")

    # Create a new event loop for this thread (more stable than asyncio.run in threads)
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        loop.run_until_complete(_run_sync_async(job_id, selected_dates=selected_dates))
    finally:
        # Clean up properly
        try:
            # Cancel any pending tasks
            pending = asyncio.all_tasks(loop)
            for task in pending:
                task.cancel()
            # Wait for cancellation
            if pending:
                loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
        finally:
            loop.close()


async def _run_sync_async(job_id: UUID, selected_dates: Optional[List[str]] = None):
    """Actual async sync implementation"""
    from app.core.database_factory import get_database

    from .service import WaterMitigationService

    logger.info(f"Background sync started for job {job_id}")

    # Get session from database factory
    database = get_database()
    db_session = database.get_session()
    try:
        service = WaterMitigationService(db_session)

        result = await service.sync_companycam_photos(job_id, selected_dates=selected_dates)
        db_session.commit()
        _invalidate_photo_list_cache()

        logger.info(f"Background sync completed for job {job_id}: {result}")
    except Exception as e:
        logger.error(f"Background sync failed for job {job_id}: {e}")
        import traceback
        logger.error(traceback.format_exc())
        db_session.rollback()
    finally:
        db_session.close()


@router.get("/jobs/{job_id}/sync-companycam-photos/status", dependencies=[_job_access])
async def get_sync_status(job_id: UUID):
    """
    Get current status of CompanyCam photo sync.

    Returns:
        Sync status with progress information
    """
    import json

    from app.core.cache import get_cache

    cache = get_cache()
    sync_key = f"companycam_sync:{job_id}"

    status_json = await cache.get(sync_key)
    if not status_json:
        return {
            'status': 'idle',
            'message': 'No sync in progress'
        }

    try:
        return json.loads(status_json)
    except (json.JSONDecodeError, TypeError) as e:
        logger.warning(f"Failed to parse sync status JSON: {e}")
        return {
            'status': 'unknown',
            'message': 'Could not parse sync status'
        }


@router.post("/jobs/{job_id}/sync-companycam-photos/cancel", dependencies=[_job_access])
async def cancel_sync(job_id: UUID):
    """
    Cancel an ongoing CompanyCam photo sync.

    Returns:
        Confirmation message
    """
    import json

    from app.core.cache import get_cache

    cache = get_cache()
    sync_key = f"companycam_sync:{job_id}"

    # Get current status
    status_json = await cache.get(sync_key)
    if not status_json:
        return {
            'success': False,
            'message': 'No sync in progress to cancel'
        }

    try:
        status = json.loads(status_json)
        if status.get('status') != 'running':
            return {
                'success': False,
                'message': f"Sync is not running (status: {status.get('status')})"
            }

        # Set cancelled flag and message
        status['status'] = 'cancelled'
        status['message'] = f"Sync cancelled. Synced {status.get('synced_count', 0)} photos before cancellation."
        await cache.set(sync_key, json.dumps(status), ttl=3600)

        # Verify cancellation was saved
        verify_json = await cache.get(sync_key)
        logger.info(f"Sync cancellation requested for job {job_id}, verified cache: {verify_json}")
        return {
            'success': True,
            'message': 'Cancellation requested. Sync will stop after current photo.'
        }
    except Exception as e:
        logger.error(f"Failed to cancel sync for job {job_id}: {e}")
        return {
            'success': False,
            'message': f'Failed to cancel: {str(e)}'
        }


# Document generation endpoints
@router.post("/jobs/{job_id}/documents/generate-pdf", response_model=WMDocumentResponse, dependencies=[_job_access])
async def generate_document_pdf(
    job_id: UUID,
    request: GenerateDocumentRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Generate PDF document from photos

    Creates a PDF with each image taking up one full page with no margins.
    Filename format: {job_address} - {document_type}.pdf

    Document types:
    - COS: Certificate of Satisfaction (multiple photos, images only)
    - EWA: Emergency Work Agreement & Authorization (1 photo, template + overlay + photo)

    Supports multiple storage sources:
    - Local filesystem
    - Google Cloud Storage (GCS)
    - CompanyCam (remote download)
    """
    import asyncio
    import tempfile
    require_photos(db, current_staff, request.photo_ids)
    temp_files = []  # Track temp files for cleanup

    try:
        import json
        import os
        from pathlib import Path

        from app.common.services.pdf_service import (
            generate_ewa_pdf,
            generate_images_pdf,
        )
        from app.core.config import settings
        from app.domains.storage.factory import StorageFactory

        # Get job to retrieve company_code for template selection
        job_dict = service.get_job(job_id)
        company_code = None
        if job_dict:
            logger.info(f"Job found: {job_dict.get('property_address')}")
            logger.info(f"Job company data: {job_dict.get('company')}")
            if job_dict.get('company'):
                company_code = job_dict['company'].get('company_code')
                logger.info(f"EWA generation using company_code: {company_code}")
            else:
                logger.warning(f"No company assigned to job {job_id}")

        # Get photo file paths and build rotation mapping
        photo_paths = []
        path_to_id = {}  # Map file path to photo_id for rotation lookup

        for photo_id in request.photo_ids:
            photo = service.photo_repo.get_by_id(str(photo_id))
            if not photo:
                raise HTTPException(status_code=404, detail=f"Photo {photo_id} not found")

            photo_dict = service.photo_repo._convert_to_dict(photo)
            if is_video(photo_dict.get('mime_type')):
                raise HTTPException(status_code=400, detail=f"{photo_dict.get('file_name')} is a video, and a PDF can only hold photos")
            file_path_str = photo_dict.get('file_path', '')
            source = photo_dict.get('source', 'local')
            external_id = photo_dict.get('external_id')
            storage_provider = settings.STORAGE_PROVIDER

            local_path = Path(file_path_str)
            photo_added = False

            # Check if local file exists (absolute or relative path)
            if local_path.exists():
                resolved = str(local_path.resolve())
                photo_paths.append(resolved)
                path_to_id[resolved] = str(photo_id)
                logger.debug(f"Using local file for photo {photo_id}: {resolved}")
                photo_added = True

            # Try cloud storage (GCS, GDrive, etc.)
            elif storage_provider and storage_provider.lower() != 'local':
                try:
                    storage = StorageFactory.get_instance(storage_provider)
                    logger.info(f"Downloading photo {photo_id} from {storage_provider}: {file_path_str}")
                    photo_bytes = await asyncio.to_thread(
                        storage.download, file_path_str, max_bytes=30 * MIB
                    )

                    if photo_bytes:
                        mime_type = photo_dict.get('mime_type', 'image/jpeg')
                        ext = '.jpg'
                        if 'png' in mime_type:
                            ext = '.png'
                        elif 'webp' in mime_type:
                            ext = '.webp'

                        temp_fd, temp_path = tempfile.mkstemp(suffix=ext)
                        os.write(temp_fd, photo_bytes)
                        os.close(temp_fd)
                        temp_files.append(temp_path)

                        photo_paths.append(temp_path)
                        path_to_id[temp_path] = str(photo_id)
                        logger.info(f"Downloaded cloud photo to temp: {temp_path}")
                        photo_added = True

                except DocumentResourceError:
                    raise
                except Exception as e:
                    logger.error(f"Failed to download from {storage_provider}: {e}")

            # Try CompanyCam for remote photos (fallback if cloud storage failed)
            if not photo_added and source == 'companycam' and external_id:
                if not settings.ENABLE_INTEGRATIONS or not settings.COMPANYCAM_API_KEY:
                    raise HTTPException(
                        status_code=503,
                        detail="CompanyCam integration not available"
                    )

                try:
                    from app.core.cache import get_cache

                    from ..integrations.companycam.client import CompanyCamClient

                    cache = get_cache()
                    companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)

                    cache_key = f"companycam:photo:url:{external_id}:original"
                    photo_url = await cache.get(cache_key)

                    if not photo_url:
                        photo_data = await companycam_client.get_photo(int(external_id))
                        if 'uris' in photo_data:
                            uris = photo_data['uris']
                            if isinstance(uris, list):
                                for uri in uris:
                                    if isinstance(uri, dict) and uri.get('type') == 'original':
                                        photo_url = uri.get('uri') or uri.get('url')
                                        if photo_url:
                                            await cache.set(cache_key, photo_url, ttl=86400)
                                        break

                    if not photo_url:
                        raise HTTPException(status_code=404, detail=f"No URL for CompanyCam photo: {photo_id}")

                    logger.info(f"Downloading CompanyCam photo {external_id}")
                    photo_bytes = await companycam_client.download_photo(photo_url)

                    mime_type = photo_dict.get('mime_type', 'image/jpeg')
                    ext = '.webp' if 'webp' in mime_type else '.png' if 'png' in mime_type else '.jpg'

                    temp_fd, temp_path = tempfile.mkstemp(suffix=ext)
                    os.write(temp_fd, photo_bytes)
                    os.close(temp_fd)
                    temp_files.append(temp_path)

                    photo_paths.append(temp_path)
                    path_to_id[temp_path] = str(photo_id)
                    logger.info(f"Downloaded CompanyCam photo to: {temp_path}")
                    photo_added = True

                except HTTPException:
                    raise
                except Exception as e:
                    logger.error(f"Failed to download CompanyCam photo {photo_id}: {e}")
                    raise HTTPException(status_code=500, detail=f"Failed to download photo: {photo_id}")

            if not photo_added:
                raise HTTPException(status_code=404, detail=f"Photo file not found: {photo_id}")

        # Build rotations dict using photo_id as key (to match paths in pdf_service)
        rotations = None
        rotations_by_path = None
        if request.rotations:
            rotations = {str(k): v for k, v in request.rotations.items()}
            rotations_by_path = {path: rotations.get(pid, 0) for path, pid in path_to_id.items()}
            logger.info(f"Photo rotations requested: {rotations}")

        # Generate filename
        doc_type_names = {
            'COS': 'Certificate of Satisfaction',
            'EWA': 'Emergency Work Agreement & Authorization',
            'Custom': 'Custom Document'
        }

        # Use custom filename if provided for Custom type
        if request.document_type == 'Custom' and request.custom_filename:
            filename = f"{request.custom_filename}.pdf"
            doc_name = 'Custom Document'
        else:
            doc_name = doc_type_names.get(request.document_type, request.document_type)
            filename = f"{request.job_address} - {doc_name}.pdf"

        # Generate PDF to temp file, then upload to cloud storage
        import tempfile

        with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as tmp:
            temp_output = tmp.name
        temp_files.append(temp_output)

        # Generate PDF based on document type. Rendering is synchronous, so
        # it runs in a worker thread rather than stalling the event loop.
        import asyncio
        if request.document_type == 'EWA':
            # EWA: Template with overlay + 1 photo
            # EWA uses date_of_loss for the date field
            if not request.date_of_loss:
                raise HTTPException(
                    status_code=400,
                    detail="date_of_loss is required for EWA document generation"
                )

            # Get rotation for the EWA photo (if any)
            ewa_rotation = 0
            if rotations and request.photo_ids:
                ewa_rotation = rotations.get(str(request.photo_ids[0]), 0)

            await asyncio.to_thread(
                generate_ewa_pdf,
                job_address=request.job_address,
                date_of_loss=request.date_of_loss,
                photo_path=photo_paths[0],  # EWA requires exactly 1 photo (validated in schema)
                output_path=temp_output,
                rotation=ewa_rotation,
                company_code=company_code,
                compress=request.compress,
                scan_effect=request.scan_effect
            )
        else:
            # COS: Images only (multiple photos)
            await asyncio.to_thread(
                generate_images_pdf, photo_paths, temp_output,
                rotations=rotations_by_path, scan_effect=request.scan_effect,
                compress=request.compress,
            )

        pdf_bytes = Path(temp_output).read_bytes()

        logger.info(f"Generated PDF: {filename} ({len(pdf_bytes)} bytes)")

        # Upload to cloud storage
        from app.common.utils.storage_helpers import upload_bytes_to_storage
        storage_info = await asyncio.to_thread(
            upload_bytes_to_storage,
            file_bytes=pdf_bytes,
            filename=filename,
            context="water-mitigation",
            context_id=str(job_id),
            category="documents",
        )

        # Create WMDocument record
        document_data = {
            "job_id": str(job_id),
            "document_type": request.document_type,
            "filename": filename,
            "file_path": storage_info["file_path"],
            "file_size": storage_info["file_size"],
            "mime_type": "application/pdf",
            "title": doc_name,
            "source_photo_ids": json.dumps(request.photo_ids),
            "photo_count": len(request.photo_ids),
            "storage_provider": storage_info["storage_provider"],
            "storage_file_id": storage_info["storage_file_id"],
            "is_active": True
        }

        created_document = service.document_repo.create(document_data)

        # Commit the transaction
        db.commit()

        logger.info(f"Created document record: {created_document.id}")

        # Return created document (schema will automatically exclude file_path)
        return created_document

    except HTTPException:
        raise
    except DocumentResourceError as e:
        db.rollback()
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to generate PDF: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        # Clean up temp files
        for temp_path in temp_files:
            try:
                if os.path.exists(temp_path):
                    os.unlink(temp_path)
                    logger.debug(f"Cleaned up temp file: {temp_path}")
            except Exception as e:
                logger.warning(f"Failed to cleanup temp file {temp_path}: {e}")


@router.get("/jobs/{job_id}/documents", response_model=List[WMDocumentResponse], dependencies=[_job_access])
def list_documents(
    job_id: UUID,
    document_type: Optional[str] = None,
    is_active: bool = True,
    db: DatabaseSession = Depends(get_db_session),
    service: WaterMitigationService = Depends(get_wm_service)
):
    """List documents for a job"""
    try:
        if document_type:
            documents = service.document_repo.get_by_type(str(job_id), document_type, is_active)
        else:
            documents = service.document_repo.get_by_job(str(job_id), is_active)

        return _attach_signature_fields(db, documents)
    except Exception as e:
        logger.error(f"Failed to list documents: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/documents/{document_id}/download")
def download_document(
    document_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Download document file"""
    try:
        document = service.document_repo.get_by_id(str(document_id))
        if not document:
            raise HTTPException(status_code=404, detail="Document not found")

        document_dict = service.document_repo._convert_to_dict(document)
        file_path_str = document_dict.get('file_path', '')
        storage_provider = document_dict.get('storage_provider', 'local')
        storage_file_id = document_dict.get('storage_file_id', '')
        mime_type = document_dict.get('mime_type', 'application/pdf')
        filename = document_dict.get('filename', 'document')

        # Cloud storage (GCS, GDrive, etc.)
        if storage_provider and storage_provider not in ('local', ''):
            from ..storage.factory import StorageFactory
            storage = StorageFactory.get_instance(storage_provider)
            download_key = storage_file_id or file_path_str
            if download_key and hasattr(storage, 'download'):
                file_bytes = storage.download(download_key)
                # Headers are latin-1 encoded, so a filename with e.g. Korean
                # in it raised and the download came back as a 500. ASCII
                # fallback plus the RFC 5987 filename* for the real name.
                from urllib.parse import quote
                ascii_filename = (
                    filename.encode('ascii', 'ignore').decode('ascii').replace('"', '').strip()
                    or "document"
                )
                content_disposition = f'attachment; filename="{ascii_filename}"'
                if ascii_filename != filename:
                    content_disposition += f"; filename*=UTF-8''{quote(filename)}"
                return Response(
                    content=file_bytes,
                    media_type=mime_type,
                    headers={'Content-Disposition': content_disposition},
                )
            raise HTTPException(status_code=404, detail="Document file not found in cloud storage")

        # Local storage
        local_path = Path(file_path_str)
        if not local_path.exists():
            raise HTTPException(status_code=404, detail="Document file not found on disk")

        return FileResponse(
            path=str(local_path),
            media_type=mime_type,
            filename=filename
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to download document: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/documents/{document_id}/preview")
def preview_document(
    document_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Preview document file in browser (inline display)"""
    try:
        document = service.document_repo.get_by_id(str(document_id))
        if not document:
            raise HTTPException(status_code=404, detail="Document not found")

        document_dict = service.document_repo._convert_to_dict(document)
        file_path_str = document_dict.get('file_path', '')
        storage_provider = document_dict.get('storage_provider', 'local')
        storage_file_id = document_dict.get('storage_file_id', '')
        mime_type = document_dict.get('mime_type', 'application/pdf')
        filename = document_dict.get('filename', 'document')

        # Cloud storage (GCS, GDrive, etc.)
        if storage_provider and storage_provider not in ('local', ''):
            from ..storage.factory import StorageFactory
            storage = StorageFactory.get_instance(storage_provider)
            download_key = storage_file_id or file_path_str
            if download_key and hasattr(storage, 'download'):
                file_bytes = storage.download(download_key)
                return Response(
                    content=file_bytes,
                    media_type=mime_type,
                    headers={
                        'Content-Disposition': f'inline; filename="{filename}"'
                    }
                )
            raise HTTPException(status_code=404, detail="Document file not found in cloud storage")

        # Local storage
        local_path = Path(file_path_str)
        if not local_path.exists():
            raise HTTPException(status_code=404, detail="Document file not found on disk")

        with open(local_path, 'rb') as f:
            content = f.read()

        return Response(
            content=content,
            media_type=mime_type,
            headers={
                'Content-Disposition': f'inline; filename="{filename}"'
            }
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to preview document: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/documents/{document_id}/source-pdf", dependencies=[_document_access])
def get_source_pdf(
    document_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Get original unannotated PDF for re-editing.

    Returns the clean source PDF without baked-in annotations,
    so the annotator can overlay annotations without duplication.

    If source PDF exists: returns it directly.
    If not (legacy): loads the baked PDF and erases annotation regions
    with white rectangles, effectively restoring a "clean" PDF.
    """
    try:
        document = service.document_repo.get_by_id(str(document_id))
        if not document:
            raise HTTPException(status_code=404, detail="Document not found")

        document_dict = service.document_repo._convert_to_dict(document)
        source_path = document_dict.get('source_pdf_path')
        source_file_id = document_dict.get('source_storage_file_id')
        storage_provider = document_dict.get('storage_provider', 'local')
        filename = document_dict.get('filename', 'document')
        annotation_data_str = document_dict.get('annotation_data')
        has_source = bool(source_path)

        def _load_pdf_bytes(file_path: str, file_id: str) -> bytes:
            """Load PDF bytes from storage."""
            if storage_provider and storage_provider not in ('local', ''):
                from ..storage.factory import StorageFactory
                storage = StorageFactory.get_instance(storage_provider)
                download_key = file_id or file_path
                if download_key and hasattr(storage, 'download'):
                    return storage.download(download_key)
                raise HTTPException(status_code=404, detail="PDF not found in cloud storage")
            local_path = Path(file_path)
            if not local_path.exists():
                raise HTTPException(status_code=404, detail="PDF not found on disk")
            with open(local_path, 'rb') as f:
                return f.read()

        if has_source:
            # Clean source PDF exists - return directly
            pdf_bytes = _load_pdf_bytes(source_path, source_file_id)
        else:
            # Legacy document: return baked PDF as-is
            # Frontend handles overlay with white background rects to cover baked annotations
            file_path_str = document_dict.get('file_path', '')
            main_file_id = document_dict.get('storage_file_id', '')
            pdf_bytes = _load_pdf_bytes(file_path_str, main_file_id)

        return Response(
            content=pdf_bytes,
            media_type='application/pdf',
            headers={
                'Content-Disposition': f'inline; filename="source_{filename}"'
            }
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to get source PDF: {e}")
        raise HTTPException(status_code=500, detail=str(e))



@router.delete("/documents/{document_id}", dependencies=[_document_access])
def delete_document(
    document_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Delete document (soft delete)"""
    try:
        success = service.document_repo.soft_delete(str(document_id))
        if not success:
            raise HTTPException(status_code=404, detail="Document not found")

        db.commit()
        return {"message": "Document deleted successfully"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to delete document: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/documents/{document_id}/document-type", response_model=WMDocumentResponse, dependencies=[_document_access])
def update_document_type(
    document_id: UUID,
    payload: dict,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update the document_type (the tag shown next to the filename).

    Body: { "document_type": "EWA" }

    The column is a free-form String(50) and several flows write their own
    values (annotated_pdf, photo_report, sketch_report), so this only
    validates that a non-empty string within the column width was sent
    rather than restricting to a fixed vocabulary.
    """
    from .models import WMDocument

    try:
        document_type = payload.get('document_type')

        if not isinstance(document_type, str) or not document_type.strip():
            raise HTTPException(
                status_code=400,
                detail="document_type must be a non-empty string"
            )

        document_type = document_type.strip()
        if len(document_type) > 50:
            raise HTTPException(
                status_code=400,
                detail="document_type must be 50 characters or fewer"
            )

        doc = db.query(WMDocument).filter(
            WMDocument.id == document_id
        ).first()
        if not doc:
            raise HTTPException(status_code=404, detail="Document not found")

        previous_type = doc.document_type
        doc.document_type = document_type

        db.commit()
        db.refresh(doc)
        logger.info(
            f"Updated document {document_id} type: "
            f"{previous_type} -> {document_type}"
        )
        return doc
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to update document type: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/documents/{document_id}/invoice-amount", response_model=WMDocumentResponse, dependencies=[_document_access])
def update_document_invoice_amount(
    document_id: UUID,
    payload: dict,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update invoice amount on a document and sync to the job.

    Body: { "invoice_amount": 1234.56 }
    Set to null to clear the amount.
    """
    from .models import WaterMitigationJob, WMDocument

    try:
        invoice_amount = payload.get('invoice_amount')

        # Get the document model directly
        doc = db.query(WMDocument).filter(WMDocument.id == document_id).first()
        if not doc:
            raise HTTPException(status_code=404, detail="Document not found")

        # Update document invoice_amount
        doc.invoice_amount = invoice_amount

        # Sync to job's invoice_amount field
        if doc.job_id:
            job = db.query(WaterMitigationJob).filter(
                WaterMitigationJob.id == doc.job_id
            ).first()
            if job:
                job.invoice_amount = invoice_amount
                logger.info(
                    f"Synced invoice_amount=${invoice_amount} "
                    f"from document {document_id} to job {doc.job_id}"
                )

        db.commit()
        db.refresh(doc)
        return doc
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to update document invoice amount: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/{job_id}/documents/upload", response_model=WMDocumentResponse, dependencies=[_job_access])
async def upload_document(
    job_id: UUID,
    file: UploadFile = File(...),
    document_type: str = Form(...),
    title: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    invoice_amount: Optional[float] = Form(None),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Upload a document file manually to a job.

    Supports document types: COS, EWA, Invoice, Sketch, Photo, etc.
    For Invoice type, invoice_amount can be provided.
    """
    try:
        # Validate document_type
        valid_types = ['COS', 'EWA', 'Invoice', 'Sketch', 'Photo', 'Photo Report', 'Other']
        if document_type not in valid_types:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid document_type. Must be one of: {', '.join(valid_types)}"
            )

        # invoice_amount only for Invoice type
        if invoice_amount is not None and document_type != 'Invoice':
            invoice_amount = None

        created = await service.upload_document(
            job_id=job_id,
            file=file,
            document_type=document_type,
            title=title,
            description=description,
            invoice_amount=invoice_amount,
        )
        db.commit()
        return created
    except DocumentResourceError as e:
        db.rollback()
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to upload document: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/{job_id}/documents/bulk-upload", response_model=List[WMDocumentResponse], dependencies=[_job_access])
async def bulk_upload_documents(
    job_id: UUID,
    files: List[UploadFile] = File(...),
    document_type: str = Form(...),
    title: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    invoice_amount: Optional[float] = Form(None),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Bulk upload multiple document files to a job.

    All files share the same document_type, title, and description.
    For Invoice type, invoice_amount can be provided (applies to all).
    """
    try:
        valid_types = ['COS', 'EWA', 'Invoice', 'Sketch', 'Photo', 'Photo Report', 'Other']
        if document_type not in valid_types:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid document_type. Must be one of: {', '.join(valid_types)}"
            )

        if not files:
            raise HTTPException(status_code=400, detail="No files provided")

        if invoice_amount is not None and document_type != 'Invoice':
            invoice_amount = None

        results = []
        for file in files:
            created = await service.upload_document(
                job_id=job_id,
                file=file,
                document_type=document_type,
                title=title,
                description=description,
                invoice_amount=invoice_amount,
            )
            results.append(created)

        db.commit()
        return results
    except DocumentResourceError as e:
        db.rollback()
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to bulk upload documents: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/{job_id}/documents/generate-from-template", dependencies=[_job_access])
def generate_document_from_template(
    job_id: UUID,
    request: dict,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Generate a prefilled PDF from a contract template and return as blob.

    The frontend opens this in the PDF annotator so the user can add
    signatures/text before saving as a WMDocument.
    """
    try:
        import json as _json
        from datetime import datetime as _dt
        from pathlib import Path as _Path

        from app.domains.contract.field_signing_api import _extract_signature_fields
        from app.domains.contract.models import ContractTemplate
        from app.domains.contract.service import ContractInstanceService

        template_id = request.get('template_id')
        if not template_id:
            raise HTTPException(status_code=400, detail="template_id is required")

        # Get the template
        template = db.query(ContractTemplate).filter(
            ContractTemplate.id == template_id
        ).first()
        if not template:
            raise HTTPException(status_code=404, detail="Contract template not found")

        if not template.field_mappings:
            raise HTTPException(status_code=400, detail="Template has no field mappings configured")

        mappings = _json.loads(template.field_mappings)
        if not mappings:
            raise HTTPException(status_code=400, detail="Template has no field mappings configured")

        # Get WM job
        job = service.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")

        # Build prefill data from WM job
        contract_svc = ContractInstanceService()
        data: dict = {'wm_job_id': str(job_id)}
        if job.get('client_id'):
            data['client_id'] = str(job['client_id'])
        if job.get('claim_id'):
            data['claim_id'] = str(job['claim_id'])
        if job.get('company_id'):
            data['company_id'] = str(job['company_id'])
        prefill_data = contract_svc._build_prefill(db, data)
        prefill_data['meta'] = {
            'current_date': _dt.utcnow().strftime('%m/%d/%Y'),
            'contract_number': '',
        }

        # Resolve template PDF bytes (return original, no text merge)
        import base64

        template_file_url = template.file_url or ''
        template_storage = template.storage_provider or 'local'

        # Use contract domain's resolver (handles cloud, default provider, and local fallback)
        from app.domains.contract.api import _resolve_contract_pdf
        template_pdf_bytes = _resolve_contract_pdf(template_file_url, template_storage)

        if not template_pdf_bytes:
            # Last resort: try configured storage provider (e.g. template was uploaded
            # as 'local' but files were later migrated to GCS)
            from app.core.config import settings as _settings
            configured = _settings.STORAGE_PROVIDER.lower()
            if configured != 'local' and configured != template_storage:
                try:
                    from app.domains.storage.factory import StorageFactory
                    storage = StorageFactory.get_instance(configured)
                    template_pdf_bytes = storage.download(template_file_url)
                except Exception as e:
                    logger.warning(f"Fallback download from {configured} failed: {e}")

        if not template_pdf_bytes:
            raise HTTPException(status_code=404, detail=f"Template PDF file not found: {template_file_url}")

        # Build text annotations from field mappings + prefill data
        # Need page dimensions to convert fontSize (pt) to ratio for vertical centering
        from io import BytesIO as _BytesIO

        from pypdf import PdfReader as _PdfReader

        import uuid as _uuid
        pdf_reader = _PdfReader(_BytesIO(template_pdf_bytes))
        page_heights: dict = {}
        for i, pg in enumerate(pdf_reader.pages):
            page_heights[i] = float(pg.mediabox.height)

        annotations_by_page: dict = {}
        filled_count = 0

        for mapping in mappings:
            field_key = mapping.get('fieldKey', '')
            value = contract_svc._resolve_field_value(prefill_data, field_key)
            if not value:
                continue

            filled_count += 1
            page_idx = mapping.get('pageIndex', 0)
            if page_idx not in annotations_by_page:
                annotations_by_page[page_idx] = {'texts': [], 'signatures': []}

            # Vertically center text within the field box
            field_y = mapping.get('y', 0)
            field_h = mapping.get('height', 0.03)
            font_size = mapping.get('fontSize', 12)
            pg_h = page_heights.get(page_idx, 792)
            font_ratio = font_size / pg_h  # fontSize in page ratio
            centered_y = field_y + (field_h - font_ratio) / 2

            annotations_by_page[page_idx]['texts'].append({
                'id': f'prefill_{_uuid.uuid4().hex[:8]}',
                'pageIndex': page_idx,
                'x': mapping.get('x', 0),
                'y': centered_y,
                'text': value,
                'fontSize': font_size,
                'fontFamily': 'Helvetica',
                'color': mapping.get('fontColor', '#000000'),
                'bold': False,
                'italic': False,
            })

        logger.info(f"Built {filled_count} text annotations from prefill data")

        # Extract signature/initial/date_signed field placements so the
        # frontend annotator can render clickable "Sign Here" boxes at the
        # positions the template author mapped, instead of silently
        # dropping these field types.
        signature_fields = [f.model_dump() for f in _extract_signature_fields(mappings)]

        property_address = job.get('property_address', 'Property')
        filename = f"{property_address} - {template.name}.pdf"

        return {
            'pdf_base64': base64.b64encode(template_pdf_bytes).decode('ascii'),
            'annotations': {
                'pages': annotations_by_page,
                'originalFilename': filename,
                'version': 1,
            },
            'signature_fields': signature_fields,
            'template_id': str(template_id),
            'filename': filename,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to generate document from template: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/{job_id}/documents/upload-annotated-pdf", response_model=WMDocumentResponse, dependencies=[_job_access])
async def upload_annotated_pdf(
    job_id: UUID,
    pdf_file: UploadFile = File(...),
    filename: str = Form(...),
    annotation_data: str = Form(None),
    document_id: str = Form(None),
    document_type: str = Form(None),
    template_id: str = Form(None),
    source_pdf_file: Optional[UploadFile] = File(None),
    signature_on_file: bool = Form(False),
    authorized: bool = Form(False),
    authorization_text: str = Form(None),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """Upload an annotated PDF with annotation data for re-editing.

    If document_id is provided, updates the existing document.
    Otherwise creates a new document record.

    source_pdf_file: Original unannotated PDF for clean re-editing.
    document_type: Document type (COS, EWA, etc.). Defaults to 'annotated_pdf'.
    template_id: ContractTemplate this document was generated from, if any.
        Lets re-edit re-derive signature/initial field placements.
    signature_on_file: The client's signature on file was put on it just now.
        authorized and authorization_text are what the person confirmed.
    """
    import json
    import os

    from . import signature_on_file as on_file_signing
    from .models import WMDocument

    if document_id:
        require_job_row(db, current_staff, WMDocument, document_id, "Document")

    try:
        # Validate file type
        if not pdf_file.filename.lower().endswith('.pdf'):
            raise HTTPException(status_code=400, detail="Only PDF files are allowed")

        safe_filename = filename if filename.endswith('.pdf') else f"{filename}.pdf"
        resolved_doc_type = document_type or "annotated_pdf"

        # Before anything is stored, so a refusal leaves no file behind
        on_file_use = None
        if signature_on_file:
            try:
                on_file_use = on_file_signing.check_use(
                    db, current_staff, job_id, authorized, authorization_text
                )
            except ValueError as e:
                raise HTTPException(status_code=400, detail=str(e))

        # Read PDF content and upload to cloud storage
        content = await pdf_file.read()

        from app.common.utils.storage_helpers import upload_bytes_to_storage
        storage_info = await asyncio.to_thread(
            upload_bytes_to_storage,
            file_bytes=content,
            filename=safe_filename,
            context="water-mitigation",
            context_id=str(job_id),
            category="documents",
        )

        # Upload original (unannotated) PDF if provided
        source_pdf_info = None
        if source_pdf_file:
            source_content = await source_pdf_file.read()
            source_filename = f"_source_{safe_filename}"
            source_pdf_info = await asyncio.to_thread(
                upload_bytes_to_storage,
                file_bytes=source_content,
                filename=source_filename,
                context="water-mitigation",
                context_id=str(job_id),
                category="documents",
            )

        if document_id:
            # Update existing document
            existing = service.document_repo.get_by_id(document_id)
            if not existing:
                raise HTTPException(status_code=404, detail="Document not found")

            update_data = {
                "filename": safe_filename,
                "file_path": storage_info["file_path"],
                "file_size": storage_info["file_size"],
                "storage_provider": storage_info["storage_provider"],
                "storage_file_id": storage_info["storage_file_id"],
                "annotation_data": annotation_data,
            }
            # Update source PDF path if provided (first time saving source for existing doc)
            if source_pdf_info and not existing.source_pdf_path:
                update_data["source_pdf_path"] = source_pdf_info["file_path"]
                update_data["source_storage_file_id"] = source_pdf_info["storage_file_id"]
            # Update document_type if provided (fix type from 'annotated_pdf' to actual type)
            if document_type and existing.document_type == "annotated_pdf":
                update_data["document_type"] = resolved_doc_type
            # Backfill template_id only if not already set — don't clobber
            # it on re-edits where the frontend doesn't resend it.
            if template_id and not existing.template_id:
                update_data["template_id"] = template_id

            updated = service.document_repo.update(document_id, update_data)
            if on_file_use:
                on_file_signing.log_use(
                    db, on_file_use, safe_filename[:-len('.pdf')], document_id, current_staff.id
                )
            db.commit()
            return _attach_signature_fields(db, [updated])[0]
        else:
            # Create new document
            document_data = {
                "job_id": str(job_id),
                "document_type": resolved_doc_type,
                "filename": safe_filename,
                "file_path": storage_info["file_path"],
                "file_size": storage_info["file_size"],
                "mime_type": "application/pdf",
                "title": safe_filename,
                "annotation_data": annotation_data,
                "photo_count": 0,
                "storage_provider": storage_info["storage_provider"],
                "storage_file_id": storage_info["storage_file_id"],
                "is_active": True,
            }
            if template_id:
                document_data["template_id"] = template_id
            if source_pdf_info:
                document_data["source_pdf_path"] = source_pdf_info["file_path"]
                document_data["source_storage_file_id"] = source_pdf_info["storage_file_id"]

            created = service.document_repo.create(document_data)
            if on_file_use:
                on_file_signing.log_use(
                    db, on_file_use, safe_filename[:-len('.pdf')], created.id, current_staff.id
                )
            db.commit()
            return _attach_signature_fields(db, [created])[0]

    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to upload annotated PDF: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/{job_id}/documents/upload-source-pdf", dependencies=[_job_access])
async def upload_source_pdf(
    job_id: UUID,
    pdf_file: UploadFile = File(...)
):
    """Upload a source PDF for annotation. Returns the PDF as a proxied URL.

    Uploads to cloud storage so it persists across deployments.
    """
    try:
        if not pdf_file.filename.lower().endswith('.pdf'):
            raise HTTPException(status_code=400, detail="Only PDF files are allowed")

        safe_filename = pdf_file.filename or "upload.pdf"
        content = await pdf_file.read()

        from app.common.utils.storage_helpers import upload_bytes_to_storage
        storage_info = await asyncio.to_thread(
            upload_bytes_to_storage,
            file_bytes=content,
            filename=safe_filename,
            context="water-mitigation",
            context_id=str(job_id),
            category="source",
        )

        return {
            "filename": safe_filename,
            "file_path": storage_info["file_path"],
            "file_size": storage_info["file_size"],
            "storage_file_id": storage_info["storage_file_id"],
            "url": f"/api/water-mitigation/jobs/{job_id}/documents/source-pdf/{storage_info['storage_file_id']}"
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to upload source PDF: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/jobs/{job_id}/documents/source-pdf/{file_id_or_name}", dependencies=[_job_access])
def serve_source_pdf(
    job_id: UUID,
    file_id_or_name: str
):
    """Serve a source PDF file for annotation viewer."""
    try:
        from ..storage.factory import StorageFactory
        storage = StorageFactory.get_instance()
        file_bytes = storage.download(file_id_or_name)

        return Response(
            content=file_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f'inline; filename="source.pdf"'}
        )
    except Exception:
        # Fallback: try as local path (legacy)
        file_path = Path("storage/water-mitigation/documents") / str(job_id) / "source" / file_id_or_name
        if file_path.exists():
            return FileResponse(
                path=str(file_path),
                media_type="application/pdf",
                filename=file_id_or_name
            )
        raise HTTPException(status_code=404, detail="Source PDF not found")


# Report config endpoints
@router.get("/jobs/{job_id}/report-config", response_model=ReportConfigResponse, dependencies=[_job_access])
def get_report_config(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service)
):
    """Get report config for job"""
    config = service.get_report_config(job_id)
    if not config:
        raise HTTPException(status_code=404, detail="Report config not found")
    return config


@router.post("/jobs/{job_id}/report-config", response_model=ReportConfigResponse, dependencies=[_job_access])
def create_report_config(
    job_id: UUID,
    config: ReportConfigCreate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Create or update report config for job"""
    try:
        # Ensure job_id in path matches body
        if config.job_id != job_id:
            raise HTTPException(status_code=400, detail="Job ID in path and body must match")

        created_config = service.create_report_config(config)
        db.commit()

        return created_config
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to create report config: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/jobs/{job_id}/report-config", response_model=ReportConfigResponse, dependencies=[_job_access])
def update_report_config(
    job_id: UUID,
    config_update: ReportConfigUpdate,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Update report config"""
    try:
        updated_config = service.update_report_config(job_id, config_update)
        if not updated_config:
            raise HTTPException(status_code=404, detail="Report config not found")

        db.commit()
        return updated_config
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to update report config: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/jobs/{job_id}/report-config", dependencies=[_job_access])
def delete_report_config(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Delete report config"""
    try:
        success = service.delete_report_config(job_id)
        if not success:
            raise HTTPException(status_code=404, detail="Report config not found")

        db.commit()
        return {"message": "Report config deleted successfully"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to delete report config: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/jobs/{job_id}/generate-report", response_class=FileResponse, dependencies=[_job_access])
async def generate_photo_report(
    job_id: UUID,
    request: GenerateReportRequest,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """Generate photo report PDF from configuration

    Can use saved config or provide inline config.
    Optionally saves the config for future use.
    """
    try:
        # Get job data
        job = service.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")

        # Get or create config
        config_dict = None
        config_id = None

        if request.config_id:
            # Use saved config
            config = service.get_report_config(job_id)
            if not config:
                raise HTTPException(status_code=404, detail="Report config not found")
            config_dict = config
            config_id = config['id']
        elif request.config:
            # Use inline config
            from .schemas import ReportConfigCreate
            config_data = request.config
            config_dict = config_data.dict()

            # Save config if requested
            if request.save_config:
                saved_config = service.create_report_config(config_data)
                db.commit()
                config_id = saved_config['id']
        else:
            raise HTTPException(status_code=400, detail="Either config_id or config must be provided")

        import asyncio

        # Run in thread: this downloads every job photo and renders the PDF
        # synchronously, which can take long enough to stall the event loop
        # (and /health with it) - the same failure mode that was hitting the
        # adjuster email send. No concurrent access to `db`/`service` happens
        # after this call, so handing the request-scoped session to the
        # worker thread here is safe.
        result = await asyncio.to_thread(
            service.generate_and_save_photo_report,
            job_id,
            config=config_dict,
            report_date=request.report_date,
            compress=request.compress,
            template_variant=request.template_variant,
            show_photo_dates=request.show_photo_dates,
            show_photo_locations=request.show_photo_locations,
            persist=request.persist,
        )

        # Return the PDF bytes directly for preview/download.
        # Content-Disposition headers are latin-1 encoded by Starlette, so a
        # filename containing non-latin-1 characters (e.g. a Korean property
        # address) would raise UnicodeEncodeError here — after the PDF was
        # already generated, uploaded, and committed. Use an ASCII-safe
        # fallback plus the RFC 5987 filename* extension for the real name.
        from starlette.responses import Response
        from urllib.parse import quote

        raw_filename = result["filename"]
        ascii_filename = raw_filename.encode('ascii', 'ignore').decode('ascii').strip() or "report.pdf"
        content_disposition = f'attachment; filename="{ascii_filename}"'
        if ascii_filename != raw_filename:
            content_disposition += f"; filename*=UTF-8''{quote(raw_filename)}"

        return Response(
            content=result["pdf_bytes"],
            media_type="application/pdf",
            headers={
                "Content-Disposition": content_disposition,
                "X-File-Id": str(result["file_id"]) if result["file_id"] else "",
                "X-Config-Id": str(config_id) if config_id else ""
            }
        )

    except HTTPException:
        raise
    except DocumentResourceError as e:
        db.rollback()
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to generate report: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


# Debug endpoint to check photo counts for a job
@router.get("/jobs/{job_id}/photos/debug-count", dependencies=[_job_access])
def debug_photo_count(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """
    Debug endpoint to analyze photo count discrepancies.

    Returns detailed breakdown of photo counts for troubleshooting.
    """
    from sqlalchemy import distinct, func

    # Total photos for this job
    total = db.query(func.count(WMPhoto.id)).filter(WMPhoto.job_id == job_id).scalar()

    # Non-trashed photos
    non_trashed = db.query(func.count(WMPhoto.id)).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.is_trashed.is_(False)
    ).scalar()

    # Trashed photos
    trashed = db.query(func.count(WMPhoto.id)).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.is_trashed.is_(True)
    ).scalar()

    # CompanyCam photos
    companycam_total = db.query(func.count(WMPhoto.id)).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.source == 'companycam'
    ).scalar()

    # Unique CompanyCam external_ids
    unique_external_ids = db.query(func.count(distinct(WMPhoto.external_id))).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.source == 'companycam'
    ).scalar()

    # Check for duplicates
    duplicate_external_ids = db.query(
        WMPhoto.external_id,
        func.count(WMPhoto.id).label('count')
    ).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.source == 'companycam',
        WMPhoto.external_id.isnot(None)
    ).group_by(WMPhoto.external_id).having(func.count(WMPhoto.id) > 1).all()

    # Photos by source
    by_source = db.query(
        WMPhoto.source,
        func.count(WMPhoto.id).label('count')
    ).filter(WMPhoto.job_id == job_id).group_by(WMPhoto.source).all()

    return {
        'job_id': str(job_id),
        'total_photos': total,
        'non_trashed': non_trashed,
        'trashed': trashed,
        'companycam_photos': {
            'total': companycam_total,
            'unique_external_ids': unique_external_ids,
            'has_duplicates': len(duplicate_external_ids) > 0,
            'duplicates': [
                {'external_id': ext_id, 'count': count}
                for ext_id, count in duplicate_external_ids
            ] if duplicate_external_ids else []
        },
        'by_source': {
            source: count for source, count in by_source
        },
        'count_by_job_result': service.photo_repo.count_by_job(job_id)
    }


# Admin/Migration endpoint to update thumbnail URLs for existing CompanyCam photos
@router.post("/admin/migrate-thumbnail-urls")
async def migrate_thumbnail_urls(
    batch_size: int = Query(50, description="Number of photos to process per batch"),
    dry_run: bool = Query(False, description="If true, only count photos without updating"),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """
    Migrate existing CompanyCam photos to use CDN thumbnail URLs.
    
    This endpoint fetches thumbnail URLs from CompanyCam API for photos
    that don't have storage_thumbnail_url set.
    
    Args:
        batch_size: Number of photos to process in one call
        dry_run: If True, only count photos needing migration
        
    Returns:
        Migration statistics
    """
    from app.core.config import settings
    from app.domains.integrations.companycam.client import CompanyCamClient
    
    if not settings.ENABLE_INTEGRATIONS or not settings.COMPANYCAM_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="CompanyCam integration not enabled"
        )
    
    # Find CompanyCam photos without thumbnail URL
    photos_to_update = db.query(WMPhoto).filter(
        WMPhoto.source == 'companycam',
        WMPhoto.external_id.isnot(None),
        (WMPhoto.storage_thumbnail_url.is_(None) | (WMPhoto.storage_thumbnail_url == ''))
    ).limit(batch_size).all()
    
    if dry_run:
        # Count total photos needing migration
        total_count = db.query(WMPhoto).filter(
            WMPhoto.source == 'companycam',
            WMPhoto.external_id.isnot(None),
            (WMPhoto.storage_thumbnail_url.is_(None) | (WMPhoto.storage_thumbnail_url == ''))
        ).count()
        
        return {
            'dry_run': True,
            'photos_needing_migration': total_count,
            'batch_size': batch_size,
            'estimated_batches': (total_count + batch_size - 1) // batch_size if total_count > 0 else 0
        }
    
    if not photos_to_update:
        return {
            'success': True,
            'message': 'No photos need migration',
            'updated': 0,
            'failed': 0,
            'remaining': 0
        }
    
    # Initialize CompanyCam client
    companycam_client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
    
    updated = 0
    failed = 0
    errors = []
    
    # Batch fetch photo data from CompanyCam
    external_ids = [int(p.external_id) for p in photos_to_update if p.external_id]
    
    try:
        photos_data = await companycam_client.get_photos_batch(external_ids)
        
        for photo in photos_to_update:
            try:
                external_id = int(photo.external_id)
                photo_data = photos_data.get(external_id)
                
                if not photo_data or 'uris' not in photo_data:
                    failed += 1
                    errors.append(f"No data for photo {photo.id} (external_id: {external_id})")
                    continue
                
                uris = photo_data['uris']
                thumbnail_url = None
                
                if isinstance(uris, list):
                    for uri in uris:
                        if isinstance(uri, dict) and uri.get('type') == 'thumbnail':
                            thumbnail_url = uri.get('uri')
                            break
                
                if thumbnail_url:
                    photo.storage_thumbnail_url = thumbnail_url
                    updated += 1
                    logger.info(f"Updated thumbnail URL for photo {photo.id}")
                else:
                    failed += 1
                    errors.append(f"No thumbnail URL found for photo {photo.id}")
                    
            except Exception as e:
                failed += 1
                errors.append(f"Error processing photo {photo.id}: {str(e)}")
                logger.error(f"Error migrating photo {photo.id}: {e}")
        
        # Commit changes
        db.commit()
        
    except Exception as e:
        db.rollback()
        logger.error(f"Batch fetch failed: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to fetch from CompanyCam: {str(e)}")
    
    # Count remaining photos
    remaining = db.query(WMPhoto).filter(
        WMPhoto.source == 'companycam',
        WMPhoto.external_id.isnot(None),
        (WMPhoto.storage_thumbnail_url.is_(None) | (WMPhoto.storage_thumbnail_url == ''))
    ).count()
    
    return {
        'success': True,
        'message': f'Migrated {updated} photos, {failed} failed',
        'updated': updated,
        'failed': failed,
        'remaining': remaining,
        'errors': errors[:10] if errors else []
    }


# =============================================================================
# AI Photo Classification Endpoints
# =============================================================================

class AIClassifyRequest(BaseModel):
    """Request for AI classification"""
    photo_ids: List[str]
    force_refresh: bool = False


class AIClassifyResponse(BaseModel):
    """Response for AI classification"""
    success: bool
    classified: int
    failed: int
    results: List[dict]


@router.get("/jobs/{job_id}/ai-results", dependencies=[_full_wm_access, _job_access])
def get_ai_results_for_job(
    job_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """
    Get all cached AI classification results for a job's photos.
    Returns results without re-running classification.
    """
    from .models import PhotoAnalysisCache, WMPhoto

    # Get all photo IDs for this job that have cached results
    rows = db.query(
        WMPhoto.id,
        PhotoAnalysisCache.ai_result,
        PhotoAnalysisCache.updated_at,
    ).join(
        PhotoAnalysisCache,
        PhotoAnalysisCache.photo_id == WMPhoto.id,
    ).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.is_trashed == False,
    ).all()

    results = []
    for photo_id, ai_result, updated_at in rows:
        if ai_result:
            results.append({
                "photo_id": str(photo_id),
                "cached": True,
                "analyzed_at": updated_at.isoformat() if updated_at else None,
                **ai_result,
            })

    return {
        "total": len(results),
        "results": results,
    }


@router.post("/photos/ai-classify", response_model=AIClassifyResponse, dependencies=[_full_wm_access])
async def ai_classify_photos(
    request: AIClassifyRequest,
    background_tasks: BackgroundTasks,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    Classify photos using AI (Claude Vision, Gemini fallback).

    This endpoint analyzes photos and suggests categories based on:
    - Moisture meter color (red/yellow/green)
    - Demolition state
    - Equipment presence and status
    - Mold detection

    Args:
        request.photo_ids: List of photo IDs to classify
        request.force_refresh: If True, re-classify even if cached result exists

    Returns:
        Classification results for each photo
    """
    from app.core.config import settings
    from .ai_classification_service import ai_classification_service

    require_photos(db, current_staff, request.photo_ids)

    if not settings.ENABLE_AI_PHOTO_CLASSIFICATION:
        raise HTTPException(
            status_code=400,
            detail="AI photo classification is disabled"
        )

    if not ai_classification_service.has_provider:
        import logging
        _logger = logging.getLogger(__name__)
        _logger.error(
            f"No AI photo classification key configured. "
            f"os.environ has ANTHROPIC_API_KEY={bool(os.environ.get('ANTHROPIC_API_KEY'))}, "
            f"GEMINI_API_KEY={bool(os.environ.get('GEMINI_API_KEY'))}, "
            f"env={settings.ENVIRONMENT}"
        )
        raise HTTPException(
            status_code=500,
            detail="ANTHROPIC_API_KEY is not configured. Check Render environment variables."
        )

    results = []
    classified = 0
    failed = 0

    for photo_id in request.photo_ids:
        try:
            # Get photo from database
            photo = service.photo_repo.get_by_id(photo_id)
            if not photo:
                results.append({
                    "photo_id": photo_id,
                    "error": "Photo not found"
                })
                failed += 1
                continue

            if is_video(photo.get('mime_type') if isinstance(photo, dict) else photo.mime_type):
                results.append({"photo_id": photo_id, "error": "Videos aren't classified"})
                continue

            # Check cache first (unless force refresh)
            if not request.force_refresh:
                cached = ai_classification_service.get_cached_result(db, photo_id)
                if cached:
                    results.append({
                        "photo_id": photo_id,
                        "cached": True,
                        **cached
                    })
                    classified += 1
                    continue

            # Get photo file path and read image
            photo_dict = service.photo_repo._convert_to_dict(photo)
            file_path = photo_dict.get('file_path')

            if not file_path:
                results.append({
                    "photo_id": photo_id,
                    "error": "Photo file path not found"
                })
                failed += 1
                continue

            # Read image data
            image_data = None
            mime_type = photo_dict.get('mime_type', 'image/jpeg')
            storage_file_id = photo_dict.get('storage_file_id')
            photo_storage_provider = photo_dict.get('storage_provider', '')

            try:
                # 1) Try local file
                from app.core.config import settings as app_settings
                base_dir = Path(app_settings.STORAGE_BASE_DIR)

                # Try file_path directly (may be absolute)
                direct_path = Path(file_path)
                if direct_path.is_absolute() and direct_path.exists():
                    with open(direct_path, 'rb') as f:
                        image_data = f.read()
                else:
                    # Try relative to base_dir
                    local_path = base_dir / file_path
                    if local_path.exists():
                        with open(local_path, 'rb') as f:
                            image_data = f.read()

                # 2) Try cloud storage with storage_file_id
                #    Only try providers that could have this file
                if image_data is None and storage_file_id:
                    from ..storage.factory import StorageFactory

                    providers_to_try = []

                    # Try the photo's own storage provider first
                    if photo_storage_provider and photo_storage_provider != 'local':
                        providers_to_try.append(photo_storage_provider)

                    # Then try currently configured provider
                    configured = app_settings.STORAGE_PROVIDER.lower()
                    if configured != 'local' and configured not in providers_to_try:
                        providers_to_try.append(configured)

                    for provider in providers_to_try:
                        try:
                            storage = StorageFactory.get_instance(provider)
                            if hasattr(storage, 'download'):
                                image_data = await asyncio.to_thread(
                                    storage.download, storage_file_id
                                )
                                logger.info(
                                    f"AI classify: photo {photo_id} "
                                    f"from {provider}"
                                )
                                break
                        except Exception:
                            continue

                # 3) CompanyCam CDN fallback for companycam-sourced photos
                if image_data is None and photo_dict.get('source') == 'companycam':
                    thumbnail_url = photo_dict.get('storage_thumbnail_url', '')
                    if thumbnail_url and thumbnail_url.startswith('http'):
                        try:
                            import httpx
                            async with httpx.AsyncClient(timeout=15) as client:
                                resp = await client.get(thumbnail_url)
                                if resp.status_code == 200:
                                    image_data = resp.content
                                    logger.info(
                                        f"AI classify: photo {photo_id} "
                                        f"from CompanyCam CDN fallback"
                                    )
                        except Exception as cdn_err:
                            logger.warning(
                                f"CompanyCam CDN fallback failed "
                                f"for {photo_id}: {cdn_err}"
                            )

                if image_data is None:
                    results.append({
                        "photo_id": photo_id,
                        "error": "Photo file not accessible"
                    })
                    failed += 1
                    continue

            except Exception as e:
                results.append({
                    "photo_id": photo_id,
                    "error": f"Failed to read image: {str(e)}"
                })
                failed += 1
                continue

            # Image is already in hand - fingerprint it for the "Similar" sort
            if not photo_dict.get('visual_signature'):
                from .photo_similarity import compute_visual_signature
                signature = await asyncio.to_thread(
                    compute_visual_signature, image_data
                )
                if signature:
                    service.photo_repo.update(photo_id, {'visual_signature': signature})

            # Classify photo
            result = await ai_classification_service.classify_photo_two_phase(
                image_data,
                mime_type
            )

            if "error" not in result:
                # Save to cache
                ai_classification_service.save_result(db, photo_id, result)
                results.append({
                    "photo_id": photo_id,
                    "cached": False,
                    **result
                })
                classified += 1
            else:
                results.append({
                    "photo_id": photo_id,
                    **result
                })
                failed += 1

        except Exception as e:
            logger.error(f"AI classification failed for photo {photo_id}: {e}")
            results.append({
                "photo_id": photo_id,
                "error": str(e)
            })
            failed += 1

    return AIClassifyResponse(
        success=failed == 0,
        classified=classified,
        failed=failed,
        results=results
    )


@router.post("/photos/{photo_id}/ai-classify", dependencies=[_full_wm_access, _photo_access])
async def ai_classify_single_photo(
    photo_id: UUID,
    force_refresh: bool = Query(False, description="Force re-classification even if cached"),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    Classify a single photo using AI.

    Returns the AI-suggested category and metadata without changing the photo's category.
    Use PATCH /photos/{photo_id}/category to actually update the category.
    """
    request = AIClassifyRequest(
        photo_ids=[str(photo_id)],
        force_refresh=force_refresh
    )
    response = await ai_classify_photos(
        request=request,
        background_tasks=BackgroundTasks(),
        service=service,
        db=db,
        current_staff=current_staff
    )

    if response.results:
        return response.results[0]
    else:
        raise HTTPException(status_code=500, detail="Classification failed")


@router.post("/photos/{photo_id}/ai-apply", dependencies=[_full_wm_access, _photo_access])
async def apply_ai_classification(
    photo_id: UUID,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_staff=Depends(get_current_staff)
):
    """
    Apply AI classification result to a photo.

    This will:
    1. Get the AI classification result (from cache or run new classification)
    2. Update the photo's category to the AI-suggested category

    Returns the updated photo.
    """
    from .ai_classification_service import ai_classification_service

    # Get cached result
    cached = ai_classification_service.get_cached_result(db, str(photo_id))

    if not cached:
        # Run classification first
        classify_response = await ai_classify_single_photo(
            photo_id=photo_id,
            force_refresh=False,
            service=service,
            db=db,
            current_staff=current_staff
        )
        if "error" in classify_response:
            raise HTTPException(
                status_code=400,
                detail=f"Classification failed: {classify_response.get('error')}"
            )
        cached = classify_response

    # Get suggested category
    suggested_category = cached.get("category", "uncategorized")

    # Update photo category
    photo = service.photo_repo.get_by_id(str(photo_id))
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    snapshots = service.snapshot_photo_categories([photo_id])
    updated = service.photo_repo.update(
        str(photo_id),
        {"category": suggested_category}
    )
    service.relocate_report_photos_for_category_change(
        snapshots, {str(photo_id): suggested_category}
    )
    db.commit()

    return {
        "success": True,
        "photo_id": str(photo_id),
        "applied_category": suggested_category,
        "ai_confidence": cached.get("confidence"),
        "rule_applied": cached.get("rule_applied"),
        "photo": service.photo_repo._convert_to_dict(updated)
    }


@router.patch("/photos/{photo_id}/category-correction", dependencies=[_photo_access])
def correct_photo_category(
    photo_id: UUID,
    category: str = Form(..., description="User-corrected category"),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session)
):
    """
    Correct a photo's category (marks as user-corrected for analytics).

    Use this endpoint when:
    - User disagrees with AI classification and wants to set a different category
    - User wants to manually categorize a photo

    This tracks the correction for pattern analysis (not used for training).
    """
    from .ai_classification_service import ai_classification_service

    photo = service.photo_repo.get_by_id(str(photo_id))
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    # Mark as user corrected in cache (for analytics)
    ai_classification_service.mark_user_corrected(db, str(photo_id), category)

    snapshots = service.snapshot_photo_categories([photo_id])

    # Update photo category
    updated = service.photo_repo.update(
        str(photo_id),
        {"category": category}
    )
    service.relocate_report_photos_for_category_change(
        snapshots, {str(photo_id): category}
    )
    db.commit()

    return {
        "success": True,
        "photo_id": str(photo_id),
        "category": category,
        "user_corrected": True,
        "photo": service.photo_repo._convert_to_dict(updated)
    }


# =============================================================================
# Google Drive Export Endpoints
# =============================================================================

@router.post("/jobs/{job_id}/export-to-gdrive", dependencies=[_job_access])
async def export_photos_to_gdrive(
    job_id: UUID,
    background_tasks: BackgroundTasks,
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
    current_user = Depends(get_current_user)
):
    """
    Export CompanyCam photos to Google Drive.

    Photos are organized in: CompanyCam/{job_address}/

    This endpoint:
    - Starts a background task to export photos
    - Returns immediately with status 'started'
    - Poll GET /export-to-gdrive/status for progress

    Only exports photos with source='companycam' (excludes manual uploads).
    Duplicate filenames in target folder are skipped.

    Returns:
        Confirmation that export has started
    """
    import json

    from app.core.cache import get_cache

    from .gdrive_export_service import GDriveExportService

    try:
        # Check if job exists
        job = service.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

        # Get job address
        job_address = (
            job.get('property_address') if isinstance(job, dict)
            else getattr(job, 'property_address', None)
        )
        if not job_address:
            raise HTTPException(
                status_code=400,
                detail="Job has no address set. Cannot create Drive folder."
            )

        # Get current user's Google Drive settings
        from app.core.config import settings
        from app.core.encryption import decrypt_text
        from app.domains.staff.service import StaffService

        # StaffService needs to be called without arguments to use the default DatabaseProvider
        # The 'db' parameter is a SQLAlchemy Session, not a DatabaseProvider
        staff_service = StaffService()
        staff = staff_service.get_by_id(current_user.id) if current_user else None
        logger.info(f"Retrieved staff: {staff is not None}, staff_id: {current_user.id if current_user else None}")

        # Initialize credential variables
        user_gdrive_json = None
        user_gdrive_folder_id = None
        oauth_tokens = None  # For OAuth authentication

        if staff:
            user_gdrive_folder_id = staff.get('gdrive_root_folder_id')
            gdrive_enabled = staff.get('gdrive_enabled', False)
            logger.info(f"Staff GDrive settings: enabled={gdrive_enabled}, folder_id={user_gdrive_folder_id}")

            if gdrive_enabled:
                # Priority 1: Check for OAuth tokens
                encrypted_refresh_token = staff.get('gdrive_oauth_refresh_token')
                logger.info(f"OAuth refresh token present: {bool(encrypted_refresh_token)}")
                if encrypted_refresh_token:
                    try:
                        oauth_tokens = {
                            'access_token': decrypt_text(staff.get('gdrive_oauth_access_token') or ''),
                            'refresh_token': decrypt_text(encrypted_refresh_token),
                            'token_expiry': staff.get('gdrive_oauth_token_expiry'),
                        }
                        logger.info(f"Successfully decrypted OAuth tokens, expiry: {oauth_tokens.get('token_expiry')}")
                    except Exception as e:
                        logger.warning(f"Failed to decrypt user OAuth tokens: {e}")

                # Priority 2: Check for Service Account JSON (only if no OAuth tokens)
                if not oauth_tokens:
                    encrypted_json = staff.get('gdrive_service_account_json')
                    if encrypted_json:
                        try:
                            user_gdrive_json = decrypt_text(encrypted_json)
                        except Exception as e:
                            logger.warning(f"Failed to decrypt user GDrive credentials: {e}")

        # Fall back to environment variables if user settings not available
        has_env_config = (
            settings.GDRIVE_SERVICE_ACCOUNT_FILE and
            settings.GDRIVE_ROOT_FOLDER_ID
        )

        if not oauth_tokens and not user_gdrive_json and not has_env_config:
            raise HTTPException(
                status_code=503,
                detail="Google Drive is not configured. "
                       "Please set up Google Drive in your Profile settings."
            )

        # Check if folder is selected (required for organized uploads)
        if not user_gdrive_folder_id and not settings.GDRIVE_ROOT_FOLDER_ID:
            raise HTTPException(
                status_code=400,
                detail="Google Drive folder not selected. "
                       "Please select a destination folder in your Profile settings."
            )

        # Check if export is already running
        cache = get_cache()
        export_key = f"{GDriveExportService.CACHE_KEY_PREFIX}:{job_id}"
        status_json = await cache.get(export_key)
        if status_json:
            try:
                status = json.loads(status_json)
                if status.get('status') == 'running':
                    return {
                        "success": False,
                        "message": "Export already in progress",
                        "status": "running"
                    }
            except (json.JSONDecodeError, TypeError, KeyError) as e:
                logger.warning(f"Failed to parse export status: {e}")

        # Count CompanyCam photos
        companycam_count = db.query(WMPhoto).filter(
            WMPhoto.job_id == job_id,
            WMPhoto.is_trashed.is_(False),
            WMPhoto.source == 'companycam'
        ).count()

        if companycam_count == 0:
            return {
                "success": False,
                "message": "No CompanyCam photos to export",
                "status": "idle"
            }

        # Set initial status
        await cache.set(export_key, json.dumps({
            'status': 'running',
            'total_photos': companycam_count,
            'uploaded_count': 0,
            'skipped_count': 0,
            'error_count': 0,
            'current_photo': 0,
            'current_filename': '',
            'errors': [],
            'message': 'Starting export to Google Drive...',
            'drive_folder_url': None
        }), ttl=3600)

        # Start background task with user credentials
        logger.info(f"Starting export with: oauth_tokens={bool(oauth_tokens)}, service_account={bool(user_gdrive_json)}, folder_id={user_gdrive_folder_id}")
        background_tasks.add_task(
            run_gdrive_export_in_background,
            job_id=job_id,
            service_account_json=user_gdrive_json,
            root_folder_id=user_gdrive_folder_id,
            oauth_tokens=oauth_tokens
        )

        return {
            "success": True,
            "message": f"Export started for {companycam_count} CompanyCam photos",
            "status": "running",
            "total_photos": companycam_count
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to start Google Drive export for job {job_id}: {e}")
        import traceback
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


def run_gdrive_export_in_background(
    job_id: UUID,
    service_account_json: Optional[str] = None,
    root_folder_id: Optional[str] = None,
    oauth_tokens: Optional[Dict[str, Any]] = None
):
    """Background task to run Google Drive export (sync wrapper for async)"""
    import asyncio
    logger.info(f"Background Google Drive export task starting for job {job_id}")

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        loop.run_until_complete(_run_gdrive_export_async(
            job_id,
            service_account_json=service_account_json,
            root_folder_id=root_folder_id,
            oauth_tokens=oauth_tokens
        ))
    finally:
        try:
            pending = asyncio.all_tasks(loop)
            for task in pending:
                task.cancel()
            if pending:
                loop.run_until_complete(
                    asyncio.gather(*pending, return_exceptions=True)
                )
        finally:
            loop.close()


async def _run_gdrive_export_async(
    job_id: UUID,
    service_account_json: Optional[str] = None,
    root_folder_id: Optional[str] = None,
    oauth_tokens: Optional[Dict[str, Any]] = None
):
    """Actual async export implementation"""
    from app.core.database_factory import get_database

    from .gdrive_export_service import GDriveExportService

    logger.info(f"Background Google Drive export started for job {job_id}")

    database = get_database()
    db_session = database.get_session()
    try:
        # Build OAuth credentials if tokens provided
        oauth_credentials = None
        if oauth_tokens and oauth_tokens.get('refresh_token'):
            try:
                from google.oauth2.credentials import Credentials
                from google.auth.transport.requests import Request
                from app.core.config import settings

                # Convert token_expiry to datetime if it's a string
                token_expiry = oauth_tokens.get('token_expiry')
                if token_expiry and isinstance(token_expiry, str):
                    from dateutil.parser import parse as parse_datetime
                    token_expiry = parse_datetime(token_expiry)

                oauth_credentials = Credentials(
                    token=oauth_tokens.get('access_token'),
                    refresh_token=oauth_tokens.get('refresh_token'),
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id=settings.GOOGLE_OAUTH_CLIENT_ID,
                    client_secret=settings.GOOGLE_OAUTH_CLIENT_SECRET,
                    expiry=token_expiry,
                )

                # Refresh token if expired
                if oauth_credentials.expired and oauth_credentials.refresh_token:
                    oauth_credentials.refresh(Request())
                    logger.info("OAuth token refreshed during export")

                logger.info(f"Successfully built OAuth credentials for export")

            except Exception as e:
                logger.error(f"Failed to build OAuth credentials: {e}")
                import traceback
                logger.error(traceback.format_exc())

        export_service = GDriveExportService(
            db_session,
            service_account_json=service_account_json,
            root_folder_id=root_folder_id,
            oauth_credentials=oauth_credentials
        )
        result = await export_service.export_to_gdrive(job_id)
        db_session.commit()
        logger.info(f"Background export completed for job {job_id}: {result}")
    except Exception as e:
        logger.error(f"Background export failed for job {job_id}: {e}")
        import traceback
        logger.error(traceback.format_exc())
        db_session.rollback()
    finally:
        db_session.close()


@router.get("/jobs/{job_id}/export-to-gdrive/status", dependencies=[_job_access])
async def get_gdrive_export_status(job_id: UUID):
    """
    Get current status of Google Drive photo export.

    Returns:
        Export status with progress information including:
        - status: 'idle', 'running', 'completed', 'cancelled', 'failed'
        - total_photos: Total CompanyCam photos to export
        - uploaded_count: Successfully uploaded count
        - skipped_count: Skipped due to duplicate filename
        - error_count: Failed uploads
        - current_photo: Current processing index
        - current_filename: Current file being processed
        - drive_folder_url: Google Drive folder URL (after first upload)
        - errors: List of last 10 error messages
    """
    from .gdrive_export_service import get_gdrive_export_status as get_status

    status = await get_status(job_id)
    if not status:
        return {
            'status': 'idle',
            'message': 'No export in progress'
        }

    return status


@router.post("/jobs/{job_id}/export-to-gdrive/cancel", dependencies=[_job_access])
async def cancel_gdrive_export(job_id: UUID):
    """
    Cancel an ongoing Google Drive photo export.

    Returns:
        Confirmation message
    """
    from .gdrive_export_service import cancel_gdrive_export as cancel_export

    success = await cancel_export(job_id)

    if success:
        return {
            'success': True,
            'message': 'Cancellation requested. Export will stop after current photo.'
        }
    else:
        return {
            'success': False,
            'message': 'No export in progress to cancel or already completed'
        }


# =============================================================================
# Photo Duplicate Detection
# =============================================================================

def _compute_image_hash(image_data: bytes, hash_size: int = 8) -> str | None:
    """
    Compute average perceptual hash (aHash) for an image.
    Returns hex string or None on failure.

    Algorithm:
    1. Resize to hash_size x hash_size
    2. Convert to grayscale
    3. Compute mean pixel value
    4. Each pixel above mean = 1, below = 0
    5. Pack bits into hex string
    """
    try:
        from PIL import Image
        import io

        img = Image.open(io.BytesIO(image_data))
        img = img.convert('L').resize((hash_size, hash_size), Image.LANCZOS)

        pixels = list(img.getdata())
        avg = sum(pixels) / len(pixels)

        bits = ''.join('1' if p > avg else '0' for p in pixels)
        # Pack into hex
        hash_int = int(bits, 2)
        return format(hash_int, f'0{hash_size * hash_size // 4}x')
    except Exception as e:
        logger.warning(f"Failed to compute image hash: {e}")
        return None


def _hamming_distance(hash1: str, hash2: str) -> int:
    """Compute hamming distance between two hex hash strings."""
    if len(hash1) != len(hash2):
        return 999
    val1 = int(hash1, 16)
    val2 = int(hash2, 16)
    xor = val1 ^ val2
    return bin(xor).count('1')


async def _load_photo_image_data(photo_dict: dict) -> bytes | None:
    """Load image data from various storage backends."""
    from app.core.config import settings as app_settings

    file_path = photo_dict.get('file_path')
    storage_file_id = photo_dict.get('storage_file_id')
    photo_storage_provider = photo_dict.get('storage_provider', '')
    image_data = None

    try:
        # 1) Try local file
        if file_path:
            base_dir = Path(app_settings.STORAGE_BASE_DIR)
            direct_path = Path(file_path)
            if direct_path.is_absolute() and direct_path.exists():
                with open(direct_path, 'rb') as f:
                    image_data = f.read()
            else:
                local_path = base_dir / file_path
                if local_path.exists():
                    with open(local_path, 'rb') as f:
                        image_data = f.read()

        # 2) Try cloud storage
        if image_data is None and storage_file_id:
            from ..storage.factory import StorageFactory
            providers_to_try = []
            if photo_storage_provider and photo_storage_provider != 'local':
                providers_to_try.append(photo_storage_provider)
            configured = app_settings.STORAGE_PROVIDER.lower()
            if configured != 'local' and configured not in providers_to_try:
                providers_to_try.append(configured)

            for provider in providers_to_try:
                try:
                    storage = StorageFactory.get_instance(provider)
                    if hasattr(storage, 'download'):
                        image_data = await asyncio.to_thread(
                            storage.download, storage_file_id
                        )
                        break
                except Exception:
                    continue

        # 3) CompanyCam CDN fallback
        if image_data is None and photo_dict.get('source') == 'companycam':
            thumbnail_url = photo_dict.get('storage_thumbnail_url', '')
            if thumbnail_url and thumbnail_url.startswith('http'):
                try:
                    import httpx
                    async with httpx.AsyncClient(timeout=15) as client:
                        resp = await client.get(thumbnail_url)
                        if resp.status_code == 200:
                            image_data = resp.content
                except Exception:
                    pass

    except Exception as e:
        logger.warning(f"Failed to load image: {e}")

    return image_data


@router.post("/jobs/{job_id}/photos/detect-duplicates", dependencies=[_job_access])
async def detect_duplicate_photos(
    job_id: UUID,
    threshold: int = Query(10, description="Hamming distance threshold (0=exact, 10=similar, max 64)"),
    service: WaterMitigationService = Depends(get_wm_service),
    db: DatabaseSession = Depends(get_db_session),
):
    """
    Detect visually duplicate/similar photos using perceptual hashing.

    Returns groups of similar photos. Each group has a 'best' photo (highest resolution)
    and one or more duplicates.

    Threshold guide:
    - 0: Exact identical images
    - 5: Very similar (minor crop/resize differences)
    - 10: Similar (default, catches most duplicates)
    - 15: Loosely similar
    """
    # Get all photos for this job
    items = [photo for photo in service.photo_repo.find_by_job(job_id) if not is_video(photo.mime_type)]

    if len(items) < 2:
        return {"groups": [], "total_duplicates": 0}

    # Compute hash for each photo
    photo_hashes: list[tuple[str, str, dict]] = []  # (photo_id, hash, photo_dict)

    for photo in items:
        photo_dict = {
            'id': str(photo.id),
            'file_path': photo.file_path,
            'file_name': photo.file_name,
            'file_size': photo.file_size,
            'mime_type': photo.mime_type,
            'category': photo.category,
            'captured_date': photo.captured_date,
            'storage_file_id': getattr(photo, 'storage_file_id', None),
            'storage_provider': getattr(photo, 'storage_provider', ''),
            'storage_thumbnail_url': getattr(photo, 'storage_thumbnail_url', ''),
            'source': getattr(photo, 'source', ''),
        }
        photo_id = photo_dict['id']

        image_data = await _load_photo_image_data(photo_dict)
        if image_data is None:
            continue

        # PIL decode of the full image is CPU-heavy - keep it off the event loop
        img_hash = await asyncio.to_thread(_compute_image_hash, image_data)
        if img_hash:
            photo_hashes.append((photo_id, img_hash, photo_dict))

    if len(photo_hashes) < 2:
        return {"groups": [], "total_duplicates": 0}

    # Group by similarity using union-find
    n = len(photo_hashes)
    parent = list(range(n))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x, y):
        px, py = find(x), find(y)
        if px != py:
            parent[px] = py

    # Compare all pairs
    for i in range(n):
        for j in range(i + 1, n):
            dist = _hamming_distance(photo_hashes[i][1], photo_hashes[j][1])
            if dist <= threshold:
                union(i, j)

    # Build groups
    from collections import defaultdict
    clusters: dict[int, list[int]] = defaultdict(list)
    for i in range(n):
        clusters[find(i)].append(i)

    # Filter to groups with 2+ members
    groups = []
    total_duplicates = 0
    for indices in clusters.values():
        if len(indices) < 2:
            continue

        group_photos = []
        for idx in indices:
            pid, phash, pdict = photo_hashes[idx]
            group_photos.append({
                "photo_id": pid,
                "hash": phash,
                "file_name": pdict.get('file_name', ''),
                "file_size": pdict.get('file_size', 0),
                "category": pdict.get('category', ''),
                "captured_date": str(pdict.get('captured_date', '')) if pdict.get('captured_date') else None,
            })

        # Best = largest file (likely highest quality)
        best = max(group_photos, key=lambda p: p.get('file_size', 0) or 0)

        groups.append({
            "best_photo_id": best["photo_id"],
            "photos": group_photos,
            "count": len(group_photos),
        })
        total_duplicates += len(group_photos) - 1  # exclude the best one

    return {
        "groups": groups,
        "total_duplicates": total_duplicates,
        "total_photos_analyzed": len(photo_hashes),
    }


def _read_cached_preview(photo_id) -> bytes | None:
    """Return a photo's disk-cached web/thumbnail preview, if one exists.
    Much cheaper than downloading the original from cloud storage."""
    from app.core.config import settings as app_settings

    cache_base_dir = Path(app_settings.STORAGE_BASE_DIR) / ".cache" / "previews"
    for size in ("web", "thumbnail"):
        cache_file = cache_base_dir / size / f"{photo_id}.webp"
        if cache_file.exists():
            return cache_file.read_bytes()
    return None


@router.post("/jobs/{job_id}/photos/visual-signatures", dependencies=[_full_wm_access, _job_access])
async def compute_photo_visual_signatures(
    job_id: UUID,
    limit: int = Query(30, ge=1, le=100, description="Max photos to fingerprint in this call"),
    db: DatabaseSession = Depends(get_db_session),
):
    """
    Fingerprint photos that have no visual_signature yet, for the gallery's
    "Similar" sort. Handles up to `limit` photos per call so the client can
    loop and show progress until `remaining` reaches 0.
    """
    from .models import WMPhoto
    from .photo_similarity import compute_visual_signature

    pending = db.query(WMPhoto).filter(
        WMPhoto.job_id == job_id,
        WMPhoto.is_trashed.is_(False),
        WMPhoto.visual_signature.is_(None),
    )
    batch = pending.limit(limit).all()

    semaphore = asyncio.Semaphore(6)

    async def fingerprint(photo) -> str | None:
        if photo.file_type == 'video' or (photo.mime_type or '').startswith('video/'):
            return None
        async with semaphore:
            image_data = await asyncio.to_thread(_read_cached_preview, photo.id)
            if image_data is None:
                image_data = await _load_photo_image_data({
                    'file_path': photo.file_path,
                    'storage_file_id': photo.storage_file_id,
                    'storage_provider': photo.storage_provider or '',
                    'storage_thumbnail_url': photo.storage_thumbnail_url or '',
                    'source': photo.source,
                })
        if image_data is None:
            return None
        return await asyncio.to_thread(compute_visual_signature, image_data)

    signatures = await asyncio.gather(*(fingerprint(photo) for photo in batch))

    computed = 0
    for photo, signature in zip(batch, signatures):
        # '' = image unreadable; keeps it from being retried on every call
        photo.visual_signature = signature or ''
        computed += 1 if signature else 0
    db.commit()

    if batch:
        _invalidate_photo_list_cache()

    return {
        "computed": computed,
        "failed": len(batch) - computed,
        "remaining": pending.count(),
    }


# ── Sheet → PA Mapping endpoints ─────────────────────────────────────────────

class SheetPAMappingRequest(BaseModel):
    pa_contact_id: Optional[str] = None


@router.get("/sheet-pa-mappings")
def list_sheet_pa_mappings(db: DatabaseSession = Depends(get_db_session)):
    """
    List all Sheet → PA Contact mappings, enriched with contact + company info.
    Also returns all sheet names seen in existing WM jobs for easy discovery.
    """
    from sqlalchemy import select, distinct
    from app.domains.water_mitigation.models import WMSheetPAMapping, WaterMitigationJob
    from app.domains.company.models import CompanyContact, Company

    # Current mappings
    mappings = db.execute(select(WMSheetPAMapping)).scalars().all()

    # Known sheet names from existing WM jobs (for display even if not yet mapped)
    known_sheets_rows = db.execute(
        select(distinct(WaterMitigationJob.google_sheet_name)).where(
            WaterMitigationJob.google_sheet_name.isnot(None)
        )
    ).scalars().all()
    known_sheet_names = set(r for r in known_sheets_rows if r)

    mapping_dict: dict = {}
    for m in mappings:
        contact_info = None
        if m.pa_contact_id:
            contact = db.execute(
                select(CompanyContact).where(CompanyContact.id == m.pa_contact_id)
            ).scalar_one_or_none()
            if contact:
                company = db.execute(
                    select(Company).where(Company.id == contact.company_id)
                ) .scalar_one_or_none()
                contact_info = {
                    "id": str(contact.id),
                    "name": contact.name,
                    "title": contact.title,
                    "email": contact.email,
                    "phone": contact.phone,
                    "company_id": str(contact.company_id) if contact.company_id else None,
                    "company_name": company.name if company else None,
                }
        mapping_dict[m.sheet_name] = {
            "sheet_name": m.sheet_name,
            "pa_contact_id": m.pa_contact_id,
            "contact": contact_info,
        }
        known_sheet_names.add(m.sheet_name)

    result = []
    for name in sorted(known_sheet_names):
        if name in mapping_dict:
            result.append(mapping_dict[name])
        else:
            result.append({"sheet_name": name, "pa_contact_id": None, "contact": None})

    return result


@router.put("/sheet-pa-mappings/{sheet_name}")
def upsert_sheet_pa_mapping(
    sheet_name: str,
    body: SheetPAMappingRequest,
    db: DatabaseSession = Depends(get_db_session),
):
    """
    Create or update the PA contact mapping for a specific sheet name.
    Pass pa_contact_id=null to clear the mapping.
    """
    from sqlalchemy import select
    from app.domains.water_mitigation.models import WMSheetPAMapping

    mapping = db.execute(
        select(WMSheetPAMapping).where(WMSheetPAMapping.sheet_name == sheet_name)
    ).scalar_one_or_none()

    if mapping:
        mapping.pa_contact_id = body.pa_contact_id
    else:
        mapping = WMSheetPAMapping(sheet_name=sheet_name, pa_contact_id=body.pa_contact_id)
        db.add(mapping)

    db.commit()
    return {"sheet_name": sheet_name, "pa_contact_id": body.pa_contact_id}


@router.delete("/sheet-pa-mappings/{sheet_name}")
def delete_sheet_pa_mapping(
    sheet_name: str,
    db: DatabaseSession = Depends(get_db_session),
):
    """Remove the PA mapping for a sheet name."""
    from sqlalchemy import select
    from app.domains.water_mitigation.models import WMSheetPAMapping

    mapping = db.execute(
        select(WMSheetPAMapping).where(WMSheetPAMapping.sheet_name == sheet_name)
    ).scalar_one_or_none()

    if mapping:
        db.delete(mapping)
        db.commit()
    return {"deleted": True, "sheet_name": sheet_name}


@router.post("/sheet-pa-mappings/apply")
def apply_sheet_pa_mappings(
    overwrite_existing: bool = Query(
        False,
        description="Also replace PAs already set on a claim (e.g. chosen by hand)",
    ),
    db: DatabaseSession = Depends(get_db_session),
):
    """
    Apply current Sheet → PA mappings to all existing WM jobs.
    For each job that has google_sheet_name set and a mapping exists,
    updates the linked Claim's pa_contact_id.

    By default this only fills claims with no PA, so a PA set by hand is
    preserved. Pass overwrite_existing=true to force the sheet's value.
    """
    from sqlalchemy import select
    from app.domains.water_mitigation.models import (
        WaterMitigationJob,
        WMSheetPAMapping,
    )
    from app.domains.client.models import Claim

    mappings = db.execute(select(WMSheetPAMapping)).scalars().all()
    mapping_lookup = {m.sheet_name: m.pa_contact_id for m in mappings if m.pa_contact_id}

    if not mapping_lookup:
        return {"applied": 0, "message": "No active mappings found"}

    jobs = db.execute(
        select(WaterMitigationJob).where(
            WaterMitigationJob.google_sheet_name.in_(list(mapping_lookup.keys())),
            WaterMitigationJob.claim_id.isnot(None),
        )
    ).scalars().all()

    from app.domains.client.claim_pa import link_pa_contact

    applied = 0
    kept = 0
    for job in jobs:
        pa_contact_id = mapping_lookup.get(job.google_sheet_name)
        if not pa_contact_id:
            continue
        claim = db.execute(
            select(Claim).where(Claim.id == job.claim_id)
        ).scalar_one_or_none()
        if not claim:
            continue
        if claim.pa_contact_id and str(claim.pa_contact_id) == str(pa_contact_id):
            if not claim.has_public_adjuster:
                # Linked before the pa_* mirror was filled: fill it now
                link_pa_contact(db, claim, pa_contact_id)
                applied += 1
            continue
        if claim.pa_contact_id and not overwrite_existing:
            # Set by hand (or by an earlier, different mapping) — leave it.
            kept += 1
            continue
        link_pa_contact(db, claim, pa_contact_id)
        applied += 1

    db.commit()
    return {"applied": applied, "kept_existing": kept, "total_jobs": len(jobs)}


# ============================================================
# Financial Comparison Endpoint
# ============================================================

@router.get("/jobs/{job_id}/financial-comparison", dependencies=[_job_access])
def get_financial_comparison(
    job_id: UUID,
    db: DatabaseSession = Depends(get_db_session),
):
    """Get financial comparison: our invoice vs insurance company's WM estimate.

    Returns our invoice amount + insurance estimate (RCV, depreciation, net ACV)
    from ClaimNegotiation sections_data or Claim.wm_estimate_amount.
    """
    try:
        from .models import WaterMitigationJob, WMScopeInvoice
        from app.domains.client.models import Claim, ClaimNegotiation
        from app.domains.invoice.models import Invoice

        job = db.query(WaterMitigationJob).filter(
            WaterMitigationJob.id == job_id
        ).first()
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")

        # --- Our Invoice ---
        our_invoice = None
        invoice_link = (
            db.query(WMScopeInvoice)
            .filter(WMScopeInvoice.job_id == str(job_id))
            .order_by(WMScopeInvoice.generated_at.desc())
            .first()
        )
        if invoice_link:
            invoice = db.query(Invoice).filter(
                Invoice.id == invoice_link.invoice_id
            ).first()
            if invoice:
                our_invoice = {
                    "invoice_id": str(invoice.id),
                    "invoice_number": invoice.invoice_number,
                    "total_amount": float(invoice.total_amount or 0),
                    "subtotal": float(invoice.subtotal or 0),
                    "tax_amount": float(invoice.tax_amount or 0),
                    "generated_at": invoice_link.generated_at.isoformat() if invoice_link.generated_at else None,
                }
        # Fallback to job-level amount
        if not our_invoice and job.invoice_amount:
            our_invoice = {
                "invoice_id": None,
                "invoice_number": job.invoice_number,
                "total_amount": float(job.invoice_amount),
                "subtotal": float(job.invoice_amount),
                "tax_amount": 0,
                "generated_at": None,
            }

        # --- Insurance Estimate ---
        insurance_estimate = None
        wm_section = None

        if job.claim_id:
            claim = db.query(Claim).filter(Claim.id == job.claim_id).first()
            if claim:
                # 1) Prefer the latest water_mitigation negotiation. Revision numbers
                # are tracked independently per estimate_category, so an unfiltered
                # "highest revision" query can return the reconstruction row instead.
                latest_neg = (
                    db.query(ClaimNegotiation)
                    .filter(
                        ClaimNegotiation.claim_id == job.claim_id,
                        ClaimNegotiation.estimate_category == 'water_mitigation',
                    )
                    .order_by(ClaimNegotiation.revision_number.desc())
                    .first()
                )
                # Fall back to any negotiation (e.g. a combined estimate that
                # contains a WM section, or legacy rows with no category).
                if not latest_neg:
                    latest_neg = (
                        db.query(ClaimNegotiation)
                        .filter(ClaimNegotiation.claim_id == job.claim_id)
                        .order_by(ClaimNegotiation.revision_number.desc())
                        .first()
                    )
                if latest_neg and latest_neg.sections_data:
                    sections = latest_neg.sections_data
                    if isinstance(sections, list):
                        def _as_wm_section(sec):
                            return {
                                "section_name": sec.get('section_name', ''),
                                "rcv": float(sec.get('rcv') or 0),
                                "depreciation": float(sec.get('depreciation') or 0),
                                "net_acv": float(sec.get('net_acv') or 0),
                                "line_item_total": float(sec.get('line_item_total') or 0),
                                "overhead_amount": float(sec.get('overhead_amount') or 0),
                                "profit_amount": float(sec.get('profit_amount') or 0),
                                "deductible": float(sec.get('deductible') or 0),
                            }

                        for sec in sections:
                            name = (sec.get('section_name') or '').lower()
                            if 'water' in name and 'mitig' in name:
                                wm_section = _as_wm_section(sec)
                                break

                        # A WM-category estimate holds only WM sections, so any
                        # single section it carries is the WM amount even when the
                        # carrier titled it something else ("Dwelling", "Estimate").
                        if (
                            wm_section is None
                            and latest_neg.estimate_category == 'water_mitigation'
                            and len(sections) == 1
                        ):
                            wm_section = _as_wm_section(sections[0])

                # Resolve the uploaded estimate PDF (document_url holds a File id)
                document_file_id = None
                document_name = None
                if latest_neg and latest_neg.document_url:
                    from app.domains.file.models import File as FileModel
                    file_rec = (
                        db.query(FileModel)
                        .filter(
                            FileModel.id == latest_neg.document_url,
                            FileModel.is_active == True,  # noqa: E712
                        )
                        .first()
                    )
                    if file_rec:
                        document_file_id = str(file_rec.id)
                        document_name = latest_neg.document_name or file_rec.original_name

                # What Clear would take back (claim_paths.clear_wm_estimate)
                wm_revision_count = (
                    db.query(ClaimNegotiation)
                    .filter(
                        ClaimNegotiation.claim_id == job.claim_id,
                        ClaimNegotiation.estimate_category == 'water_mitigation',
                    )
                    .count()
                )

                insurance_estimate = {
                    "wm_revision_count": wm_revision_count,
                    "can_clear": bool(
                        wm_revision_count
                        or claim.wm_estimate_amount is not None
                        or claim.wm_estimate_file_id
                    ),
                    "wm_cost_status": claim.wm_cost_status,
                    # Set when the carrier pays our invoice (paid_per_invoice)
                    "approved_amount": float(job.approved_amount) if job.approved_amount is not None else None,
                    "wm_estimate_amount": float(claim.wm_estimate_amount) if claim.wm_estimate_amount else None,
                    "wm_section": wm_section,
                    "estimate_category": latest_neg.estimate_category if latest_neg else None,
                    "document_file_id": document_file_id,
                    "document_name": document_name,
                    # Claim-level totals for reference
                    "claim_rcv": float(claim.current_rcv or 0),
                    "claim_acv": float(claim.current_acv or 0),
                    "claim_depreciation": float(claim.current_depreciation or 0),
                    "negotiation_revision": latest_neg.revision_number if latest_neg else None,
                    "negotiation_type": latest_neg.revision_type if latest_neg else None,
                    "negotiation_date": latest_neg.date_received.isoformat() if latest_neg and latest_neg.date_received else None,
                    # Only an amount typed in (insurance-estimate/manual): no estimate came
                    "is_manual": bool(
                        latest_neg
                        and (latest_neg.extraction_metadata or {}).get('is_manual')
                    ),
                }

        # --- Comparison ---
        our_total = our_invoice["total_amount"] if our_invoice else 0
        insurance_total = 0
        if wm_section:
            insurance_total = wm_section["rcv"]
        elif insurance_estimate and insurance_estimate.get("wm_estimate_amount"):
            insurance_total = insurance_estimate["wm_estimate_amount"]

        difference = our_total - insurance_total if insurance_total > 0 else None

        return {
            "our_invoice": our_invoice,
            "insurance_estimate": insurance_estimate,
            "comparison": {
                "our_total": our_total,
                "insurance_total": insurance_total,
                "difference": difference,
                "difference_pct": round((difference / insurance_total) * 100, 1) if difference is not None and insurance_total > 0 else None,
            },
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error getting financial comparison: {e}")
        raise HTTPException(status_code=500, detail=str(e))


# ============================================================
# Insurance Estimate Upload (WM side)
# ============================================================

# Keywords used to pick the water-mitigation slice out of a combined
# (rebuild + WM) insurance estimate. Kept in sync with the follow-up
# dashboard's ESTIMATE_CATEGORIES.water_mitigation.sectionKeywords.
WM_SECTION_KEYWORDS = [
    'water mitigation', 'water mit', 'mitigation', 'emergency service',
    'dry out', 'dryout', 'drying', 'dehumidifier', 'extraction',
    'water extraction', 'remediation',
]


def _score_wm_section(section: Dict[str, Any]) -> int:
    """Score how strongly a parsed section looks like water mitigation."""
    name = (section.get('section_name') or '').lower()
    if not name:
        return 0
    # An explicit "water mitigation" title beats every other signal.
    if 'water' in name and 'mitig' in name:
        return 100
    return sum(10 for kw in WM_SECTION_KEYWORDS if kw in name)


def _pick_wm_section(sections: List[Dict[str, Any]]) -> Optional[int]:
    """Return the index of the most WM-looking section, or None."""
    if not sections:
        return None
    best_idx, best_score = None, 0
    for idx, sec in enumerate(sections):
        score = _score_wm_section(sec)
        if score > best_score:
            best_idx, best_score = idx, score
    # A single-section estimate is a WM-only document by definition.
    if best_idx is None and len(sections) == 1:
        return 0
    return best_idx


@router.post("/jobs/{job_id}/insurance-estimate/parse", dependencies=[_job_access])
async def parse_wm_insurance_estimate(
    job_id: UUID,
    file: UploadFile = File(...),
):
    """Parse an insurance estimate PDF and pre-select its water-mitigation section.

    Does not persist anything - the client reviews/adjusts the detected
    section and then calls the save endpoint below.
    """
    import tempfile

    if not file.filename or not file.filename.lower().endswith('.pdf'):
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

        from app.domains.client.negotiation_pdf_service import extract_summary_from_pdf
        # PDF text extraction is blocking CPU work - run it on a worker thread
        result = await asyncio.to_thread(extract_summary_from_pdf, tmp_path)
        sections = result.get("sections") or []

        wm_index = _pick_wm_section(sections)
        is_combined = len(sections) > 1

        return {
            "sections": sections,
            "totals": result.get("totals") or {},
            "validation": result.get("validation") or {},
            "wm_section_index": wm_index,
            "is_combined": is_combined,
            "file_name": file.filename,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error parsing WM insurance estimate: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if tmp_path and os.path.isfile(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


@router.post("/jobs/{job_id}/insurance-estimate", dependencies=[_job_access])
async def save_wm_insurance_estimate(
    job_id: UUID,
    file: UploadFile = File(...),
    wm_amount: float = Form(...),
    wm_section: Optional[str] = Form(None),
    is_combined: bool = Form(False),
    sections_data: Optional[str] = Form(None),
    notes: Optional[str] = Form(None),
    db: DatabaseSession = Depends(get_db_session),
):
    """Upload an insurance estimate for a WM job and record the WM amount.

    Stores the PDF and creates a ClaimNegotiation row with
    estimate_category='water_mitigation', so the estimate also surfaces on
    the client and follow-up screens. Handles both WM-only estimates and
    combined (rebuild + WM) estimates, where only the WM slice is recorded.
    """
    import io
    import json

    from sqlalchemy import func

    from app.domains.client.claim_paths import wm_estimate_fields
    from app.domains.client.models import Claim, ClaimNegotiation
    from app.domains.file.service import FileService
    from .models import WaterMitigationJob

    if not file.filename or not file.filename.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")

    job = db.query(WaterMitigationJob).filter(
        WaterMitigationJob.id == job_id
    ).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.claim_id:
        raise HTTPException(
            status_code=400,
            detail=(
                "This job is not linked to a claim. Link the job to a claim "
                "before uploading an insurance estimate."
            ),
        )

    claim = db.query(Claim).filter(Claim.id == job.claim_id).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Linked claim not found")

    # Parse optional JSON payloads from the multipart form
    parsed_wm_section = None
    if wm_section:
        try:
            parsed_wm_section = json.loads(wm_section)
        except Exception:
            logger.warning("Invalid wm_section JSON; ignoring")
    parsed_all_sections = None
    if sections_data:
        try:
            parsed_all_sections = json.loads(sections_data)
        except Exception:
            logger.warning("Invalid sections_data JSON; ignoring")

    # --- Store the PDF ---
    file_content = await file.read()
    address_part = (job.property_address or '').strip()

    next_revision = (
        db.query(func.max(ClaimNegotiation.revision_number))
        .filter(
            ClaimNegotiation.claim_id == str(job.claim_id),
            ClaimNegotiation.estimate_category == 'water_mitigation',
        )
        .scalar() or 0
    ) + 1

    ext = os.path.splitext(file.filename)[1] or '.pdf'
    if address_part:
        safe_address = (
            address_part.replace('/', '-').replace('\\', '-')
            .replace(':', '').replace('"', '')
        )
        upload_filename = f"{safe_address}-WM-Estimate-v{next_revision}{ext}"
    else:
        upload_filename = f"WM-Estimate-v{next_revision}{ext}"

    file_id = None
    try:
        from app.core.database_factory import get_database
        fs = FileService(get_database())
        try:
            file_record = await fs.upload_file(
                file_data=io.BytesIO(file_content),
                original_filename=upload_filename,
                content_type=file.content_type or "application/pdf",
                context="negotiation",
                context_id=str(job.claim_id),
            )
            fs.repository.db_session.commit()
            file_id = str(file_record.get("id", ""))
        finally:
            fs.repository.db_session.close()
    except Exception as e:
        logger.error(f"WM insurance estimate upload failed: {e}")
        raise HTTPException(status_code=500, detail="Failed to store the estimate PDF")

    # --- Record the negotiation (WM category) ---
    # Store only the WM slice so the comparison card reads the right amount,
    # even when the source PDF also covers rebuild.
    wm_sections = [parsed_wm_section] if parsed_wm_section else None
    dep = float((parsed_wm_section or {}).get('depreciation') or 0)
    net_acv = float((parsed_wm_section or {}).get('net_acv') or 0)

    if is_combined:
        default_note = 'Water Mitigation portion of a combined insurance estimate'
    else:
        default_note = 'Water Mitigation insurance estimate'

    negotiation = ClaimNegotiation(
        claim_id=str(job.claim_id),
        revision_number=next_revision,
        revision_type='initial' if next_revision == 1 else 'supplement',
        estimate_category='water_mitigation',
        rcv_amount=wm_amount,
        acv_amount=net_acv or wm_amount,
        depreciation_amount=dep,
        deductible=float((parsed_wm_section or {}).get('deductible') or 0),
        date_received=datetime.now(),
        received_from='Insurance Company',
        document_url=file_id,
        document_name=upload_filename,
        sections_data=wm_sections,
        extraction_metadata={
            'source': 'wm_job_upload',
            'job_id': str(job_id),
            'is_combined': is_combined,
            # Keep the full parse for reference when the PDF covered rebuild too.
            'all_sections': parsed_all_sections if is_combined else None,
            # What clearing the estimate puts back
            'claim_before': wm_estimate_fields(claim),
        },
        notes=notes or default_note,
    )
    db.add(negotiation)

    # Keep the claim's WM fields in sync - the comparison card and the
    # follow-up screen both fall back to these.
    claim.wm_cost_status = 'included_in_rebuild' if is_combined else 'separate_estimate'
    claim.wm_estimate_amount = wm_amount
    if file_id:
        claim.wm_estimate_file_id = file_id
        claim.wm_estimate_file_name = upload_filename

    db.commit()
    db.refresh(negotiation)

    return {
        "success": True,
        "negotiation_id": str(negotiation.id),
        "revision_number": negotiation.revision_number,
        "wm_amount": wm_amount,
        "file_id": file_id,
        "file_name": upload_filename,
        "is_combined": is_combined,
    }


class WMManualEstimateRequest(BaseModel):
    """Manually entered water-mitigation amount from the comparison card."""

    wm_amount: float = Field(..., ge=0, description="Water mitigation RCV amount")
    notes: Optional[str] = None


@router.post("/jobs/{job_id}/insurance-estimate/manual", dependencies=[_job_access])
def save_wm_insurance_estimate_manual(
    job_id: UUID,
    payload: WMManualEstimateRequest,
    db: DatabaseSession = Depends(get_db_session),
):
    """Record a hand-entered WM insurance estimate amount (no PDF).

    Mirrors the upload endpoint: creates a new water_mitigation
    ClaimNegotiation revision and syncs the claim's WM fields, so the
    comparison card, the follow-up dashboard and the supplement screens all
    read the same number. Only RCV is captured - depreciation and net ACV
    stay unset because a typed-in figure carries no breakdown.
    """
    from sqlalchemy import func

    from app.domains.client.claim_paths import wm_estimate_fields
    from app.domains.client.models import Claim, ClaimNegotiation
    from .models import WaterMitigationJob

    job = db.query(WaterMitigationJob).filter(
        WaterMitigationJob.id == job_id
    ).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.claim_id:
        raise HTTPException(
            status_code=400,
            detail=(
                "This job is not linked to a claim. Link the job to a claim "
                "before recording an insurance estimate."
            ),
        )

    claim = db.query(Claim).filter(Claim.id == job.claim_id).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Linked claim not found")

    wm_amount = float(payload.wm_amount)

    next_revision = (
        db.query(func.max(ClaimNegotiation.revision_number))
        .filter(
            ClaimNegotiation.claim_id == str(job.claim_id),
            ClaimNegotiation.estimate_category == 'water_mitigation',
        )
        .scalar() or 0
    ) + 1

    # A single WM section so the comparison card resolves the amount the same
    # way it does for a parsed PDF, instead of falling through to the claim.
    wm_sections = [{
        'section_name': 'Water Mitigation',
        'rcv': wm_amount,
        'depreciation': 0,
        'net_acv': wm_amount,
        'line_item_total': wm_amount,
        'overhead_amount': 0,
        'profit_amount': 0,
        'deductible': 0,
        'is_manual': True,
    }]

    negotiation = ClaimNegotiation(
        claim_id=str(job.claim_id),
        revision_number=next_revision,
        revision_type='initial' if next_revision == 1 else 'supplement',
        estimate_category='water_mitigation',
        rcv_amount=wm_amount,
        acv_amount=wm_amount,
        depreciation_amount=0,
        deductible=0,
        date_received=datetime.now(),
        received_from='Manual Entry',
        sections_data=wm_sections,
        extraction_metadata={
            'source': 'wm_job_manual',
            'job_id': str(job_id),
            'is_manual': True,
            # What clearing the estimate puts back
            'claim_before': wm_estimate_fields(claim),
        },
        notes=payload.notes or 'Water Mitigation estimate entered manually',
    )
    db.add(negotiation)

    claim.wm_cost_status = 'separate_estimate'
    claim.wm_estimate_amount = wm_amount

    db.commit()
    db.refresh(negotiation)

    return {
        "success": True,
        "negotiation_id": str(negotiation.id),
        "revision_number": negotiation.revision_number,
        "wm_amount": wm_amount,
        "is_manual": True,
    }


@router.delete("/jobs/{job_id}/insurance-estimate", dependencies=[_job_access])
def clear_wm_insurance_estimate(
    job_id: UUID,
    db: DatabaseSession = Depends(get_db_session),
):
    """Clear the claim's WM insurance estimate when it was entered by mistake.

    Every WM estimate revision on the claim goes, the claim's WM fields go back
    to what they were before it, and with that the client's stage too
    (claim_paths.clear_wm_estimate).
    """
    from app.domains.client.claim_paths import clear_wm_estimate
    from app.domains.client.models import Claim
    from .models import WaterMitigationJob

    job = db.query(WaterMitigationJob).filter(
        WaterMitigationJob.id == job_id
    ).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.claim_id:
        raise HTTPException(status_code=400, detail="This job is not linked to a claim.")
    claim = db.query(Claim).filter(Claim.id == job.claim_id).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Linked claim not found")

    result = clear_wm_estimate(db, claim, job_id=str(job.id))
    if result is None:
        raise HTTPException(status_code=404, detail="There is no WM insurance estimate to clear.")
    db.commit()
    return {"success": True, **result}


class WMPaidPerInvoiceRequest(BaseModel):
    """Insurance pays our WM invoice as billed, so no WM estimate is coming."""

    paid_per_invoice: bool = True
    # What the carrier approved, when it differs from our invoice
    approved_amount: Optional[float] = Field(None, ge=0)
    notes: Optional[str] = None


@router.post("/jobs/{job_id}/insurance-estimate/paid-per-invoice", dependencies=[_job_access])
def set_wm_paid_per_invoice(
    job_id: UUID,
    payload: WMPaidPerInvoiceRequest,
    db: DatabaseSession = Depends(get_db_session),
):
    """Mark (or unmark) the claim's WM as paid per our invoice.

    No insurance WM estimate is recorded. The job's approved amount becomes
    the invoice amount (or the one given), the open "WM docs sent" follow-up
    closes and the WM payment stage opens. The rebuild estimate still comes
    from the carrier, or from a non-WM company when the carrier asks for one.
    """
    from app.domains.client.claim_paths import (
        record_wm_paid_per_invoice, undo_wm_paid_per_invoice,
    )
    from app.domains.client.models import Claim
    from .models import WaterMitigationJob

    job = db.query(WaterMitigationJob).filter(
        WaterMitigationJob.id == job_id
    ).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.claim_id:
        raise HTTPException(
            status_code=400,
            detail="This job is not linked to a claim. Link the job to a claim first.",
        )
    claim = db.query(Claim).filter(Claim.id == job.claim_id).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Linked claim not found")

    if payload.paid_per_invoice:
        record_wm_paid_per_invoice(
            db, claim,
            approved_amount=payload.approved_amount,
            notes=payload.notes,
            job_id=str(job.id),
        )
    else:
        undo_wm_paid_per_invoice(db, claim)
    db.commit()

    return {
        "success": True,
        "wm_cost_status": claim.wm_cost_status,
        "approved_amount": float(job.approved_amount) if job.approved_amount is not None else None,
    }


# ============================================================
# Adjuster Email Endpoints
# ============================================================

def get_adjuster_email_service():
    from .adjuster_email_service import AdjusterEmailService
    return AdjusterEmailService()


@router.get("/jobs/{job_id}/adjuster-email-info", dependencies=[_job_access])
def get_adjuster_email_info(job_id: UUID, current_staff=Depends(get_current_staff)):
    """Get adjuster/PA info, document readiness, and email accounts for sending."""
    service = get_adjuster_email_service()
    try:
        info = service.get_adjuster_info(
            str(job_id), sender_email=current_staff.email, staff=current_staff,
        )
        readiness = service.get_document_readiness(str(job_id))
        return {**info, "documents": readiness}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"Error getting adjuster email info: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class DocumentSlotOverrideRequest(BaseModel):
    document_id: Optional[str] = None  # None/null clears the override


@router.get("/jobs/{job_id}/document-slot-overrides", dependencies=[_job_access])
def get_document_slot_overrides(job_id: UUID):
    """List the job's manual slot -> document mappings."""
    service = get_adjuster_email_service()
    try:
        return service.list_slot_overrides(str(job_id))
    except Exception as e:
        logger.error(f"Error listing document slot overrides: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/jobs/{job_id}/document-slot-overrides/{slot_key}", dependencies=[_job_access])
def set_document_slot_override(
    job_id: UUID,
    slot_key: str,
    data: DocumentSlotOverrideRequest,
):
    """Map one of the job's documents to a required email slot.

    Send document_id=null to clear the mapping and fall back to the
    automatic document_type matching.
    """
    service = get_adjuster_email_service()
    try:
        return service.set_slot_override(
            str(job_id), slot_key, data.document_id
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error setting document slot override: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/jobs/{job_id}/email-attachments/{slot_key}", dependencies=[_job_access])
def preview_email_attachment(job_id: UUID, slot_key: str):
    """The file a send would attach for this slot, to check it before sending."""
    service = get_adjuster_email_service()
    try:
        attachment = service.get_attachment_preview(str(job_id), slot_key)
    except DocumentResourceError as e:
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error previewing email attachment: {e}")
        raise HTTPException(status_code=500, detail="Failed to load the document")
    return Response(content=attachment["data"], media_type=attachment["mime_type"])


@router.post("/jobs/{job_id}/generate-adjuster-email", dependencies=[_job_access])
def generate_adjuster_email(
    job_id: UUID,
    custom_notes: str = Query("", description="Additional notes to include"),
):
    """Generate email template for sending WM documents to adjuster."""
    service = get_adjuster_email_service()
    result = service.generate_adjuster_email(str(job_id), custom_notes)
    if not result.get("subject"):
        raise HTTPException(status_code=404, detail="Job not found")
    return result


class SendToAdjusterRequest(BaseModel):
    to_addresses: List[str]
    cc_addresses: Optional[List[str]] = []
    bcc_addresses: Optional[List[str]] = []
    subject: str
    body_html: str
    email_account_id: Optional[str] = None
    from_address: Optional[str] = None
    selected_documents: Optional[List[str]] = None


@router.post("/jobs/{job_id}/send-to-adjuster", dependencies=[_job_access])
async def send_to_adjuster(
    job_id: UUID, data: SendToAdjusterRequest, current_staff=Depends(get_current_staff),
):
    """Send water mitigation documents to insurance adjuster via email.

    Attaches selected documents (photo_report, invoice, w9, cos, ewa, sketch).
    BCC can include PA email for copy.
    """
    import asyncio

    service = get_adjuster_email_service()
    try:
        # Run in thread: this does blocking storage downloads, PDF
        # compression, and an SMTP send - running it directly on the event
        # loop stalls every other request (including /health) for the
        # duration, which has caused Render to kill the instance as
        # unresponsive mid-send.
        result = await asyncio.to_thread(
            service.send_to_adjuster, str(job_id), data.dict(), sender=current_staff,
        )
        return result
    except DocumentResourceError as e:
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error sending to adjuster: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to send: {str(e)}",
        )


# ============================================================
# Follow-Up Email Endpoints
# ============================================================

@router.post("/jobs/{job_id}/generate-followup-email", dependencies=[_job_access])
def generate_followup_email(
    job_id: UUID,
    custom_notes: str = Query("", description="Additional notes to include"),
    template: Optional[str] = Query(
        None, description="receipt | review_status | review_update; defaults from job status",
    ),
):
    """Generate follow-up email template for adjuster who hasn't responded."""
    service = get_adjuster_email_service()
    result = service.generate_followup_email(str(job_id), custom_notes, template)
    if not result.get("subject"):
        raise HTTPException(status_code=404, detail="Job not found")
    return result


@router.get("/jobs/{job_id}/followup-task", dependencies=[_job_access])
def get_open_followup_task(job_id: UUID):
    """The claim's unresolved WM docs follow-up for this job, if any."""
    service = get_adjuster_email_service()
    return {"task": service.get_open_followup_task(str(job_id))}


class FollowUpEmailRequest(BaseModel):
    to_addresses: List[str]
    cc_addresses: Optional[List[str]] = []
    bcc_addresses: Optional[List[str]] = []
    subject: str
    body_html: str
    email_account_id: Optional[str] = None
    from_address: Optional[str] = None
    selected_documents: Optional[List[str]] = []


@router.post("/jobs/{job_id}/send-followup", dependencies=[_job_access])
async def send_followup_email(
    job_id: UUID, data: FollowUpEmailRequest, current_staff=Depends(get_current_staff),
):
    """Send follow-up email to adjuster. Does NOT update documents_sent_date.
    Optionally re-attach selected documents.
    """
    import asyncio

    service = get_adjuster_email_service()
    try:
        # See send_to_adjuster above: offload the blocking SMTP send so it
        # can't stall the event loop (and the health check) long enough for
        # Render to kill the instance mid-send.
        result = await asyncio.to_thread(
            service.send_followup, str(job_id), data.dict(), sender=current_staff,
        )
        return result
    except DocumentResourceError as e:
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error sending follow-up: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to send follow-up: {str(e)}",
        )


# ============================================================
# Email Selected Documents
# ============================================================

class SendDocumentsEmailRequest(BaseModel):
    to_addresses: List[str]
    cc_addresses: Optional[List[str]] = []
    bcc_addresses: Optional[List[str]] = []
    subject: str
    body_html: str
    email_account_id: Optional[str] = None
    from_address: Optional[str] = None
    document_ids: List[UUID] = []


@router.post("/jobs/{job_id}/send-documents", dependencies=[_job_access])
async def send_documents_email(
    job_id: UUID, data: SendDocumentsEmailRequest, current_staff=Depends(get_current_staff),
):
    """Email the documents selected in the Documents tab, as saved.

    Does NOT update documents_sent_date or the job status.
    """
    import asyncio

    service = get_adjuster_email_service()
    try:
        # See send_to_adjuster above: offload the blocking downloads and SMTP
        # send so they can't stall the event loop.
        result = await asyncio.to_thread(
            service.send_documents, str(job_id), data.dict(), sender=current_staff,
        )
        return result
    except DocumentResourceError as e:
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error emailing documents: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to send documents: {str(e)}",
        )
