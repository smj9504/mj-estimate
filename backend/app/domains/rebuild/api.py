"""
Rebuild domain API endpoints.
"""

import json
import logging
import uuid
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form

from app.common.services.document_resources import DocumentResourceError
from app.core.database_factory import get_db_session as get_db
from app.domains.auth.company_scope import (
    claim_condition,
    require_claim,
    require_document,
    sees_everything,
)
from app.domains.auth.dependencies import get_current_staff
from app.domains.rebuild.models import RebuildCompletionDoc, RebuildProject
from app.domains.rebuild.schemas import (
    RebuildCompletionDocCreate,
    RebuildCompletionDocResponse,
    RebuildCompletionDocUpdate,
    RebuildContractorCreate,
    RebuildContractorResponse,
    RebuildContractorUpdate,
    RebuildDashboardStats,
    RebuildProjectCreate,
    RebuildProjectListResponse,
    RebuildProjectResponse,
    RebuildProjectUpdate,
    RebuildInvoicePreview,
    RebuildInvoiceRequest,
    RebuildScopeDraftRequest,
    RebuildScopeDraftResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter()


def _get_service():
    from app.domains.rebuild.service import RebuildService
    return RebuildService()


def _require_project(db, staff, project_id) -> None:
    """404 unless the project is on a claim the staff member may see"""
    require_document(db, staff, RebuildProject, project_id, "Project", company_attr=None)


def _require_doc(db, staff, doc_id) -> None:
    """404 unless the completion doc's own project (not the one in the URL)
    is on a claim the staff member may see"""
    if sees_everything(staff):
        return
    try:
        doc_id = str(uuid.UUID(str(doc_id)))
    except ValueError:
        raise HTTPException(status_code=404, detail="Document not found")
    row = db.query(RebuildCompletionDoc.project_id).filter(RebuildCompletionDoc.id == doc_id).first()
    require_document(db, staff, RebuildProject, row[0] if row else None, "Document", company_attr=None)


# ============================================================
# Contractors (a directory, not tied to a claim)
# ============================================================

@router.get("/rebuild/contractors", response_model=List[RebuildContractorResponse])
def list_contractors(current_staff=Depends(get_current_staff)):
    return _get_service().get_contractors()


@router.get("/rebuild/contractors/{contractor_id}", response_model=RebuildContractorResponse)
def get_contractor(contractor_id: str, current_staff=Depends(get_current_staff)):
    result = _get_service().get_contractor(contractor_id)
    if not result:
        raise HTTPException(status_code=404, detail="Contractor not found")
    return result


@router.post("/rebuild/contractors", response_model=RebuildContractorResponse)
def create_contractor(data: RebuildContractorCreate, current_staff=Depends(get_current_staff)):
    try:
        return _get_service().create_contractor(data.dict())
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/rebuild/contractors/{contractor_id}", response_model=RebuildContractorResponse)
def update_contractor(
    contractor_id: str,
    data: RebuildContractorUpdate,
    current_staff=Depends(get_current_staff),
):
    result = _get_service().update_contractor(contractor_id, data.dict(exclude_unset=True))
    if not result:
        raise HTTPException(status_code=404, detail="Contractor not found")
    return result


@router.delete("/rebuild/contractors/{contractor_id}")
def delete_contractor(contractor_id: str, current_staff=Depends(get_current_staff)):
    if not _get_service().delete_contractor(contractor_id):
        raise HTTPException(status_code=404, detail="Contractor not found")
    return {"success": True}


# ============================================================
# Projects
# ============================================================

@router.get("/rebuild/projects", response_model=RebuildProjectListResponse)
def list_projects(
    status: Optional[str] = Query(None),
    contractor_id: Optional[str] = Query(None),
    claim_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None, description="Address, title, client, claim # or contractor"),
    customer_managed: bool = Query(
        False, description="true lists only the projects the customer builds with their own contractor"
    ),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    items, total = _get_service().get_projects({
        "status": status, "contractor_id": contractor_id,
        "claim_id": claim_id, "search": search,
        "customer_managed": customer_managed,
        "page": page, "page_size": page_size,
    }, scope=claim_condition(db, current_staff, RebuildProject.claim_id))
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/rebuild/projects/stats", response_model=RebuildDashboardStats)
def get_project_stats(db=Depends(get_db), current_staff=Depends(get_current_staff)):
    return _get_service().get_dashboard_stats(
        claim_condition(db, current_staff, RebuildProject.claim_id)
    )


@router.get("/rebuild/projects/by-claim/{claim_id}", response_model=List[RebuildProjectResponse])
def get_projects_by_claim(claim_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    require_claim(db, current_staff, claim_id)
    return _get_service().get_projects_by_claim(claim_id)


@router.get("/rebuild/projects/{project_id}", response_model=RebuildProjectResponse)
def get_project(project_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_project(db, current_staff, project_id)
    result = _get_service().get_project(project_id)
    if not result:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@router.post("/rebuild/projects", response_model=RebuildProjectResponse)
def create_project(
    data: RebuildProjectCreate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    require_claim(db, current_staff, data.claim_id)
    try:
        return _get_service().create_project(data.dict())
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/rebuild/projects/{project_id}", response_model=RebuildProjectResponse)
def update_project(
    project_id: str,
    data: RebuildProjectUpdate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_project(db, current_staff, project_id)
    result = _get_service().update_project(project_id, data.dict(exclude_unset=True))
    if not result:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@router.post("/rebuild/projects/{project_id}/scope-draft", response_model=RebuildScopeDraftResponse)
def draft_scope(
    project_id: str,
    data: RebuildScopeDraftRequest,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """A rough scope of work read from the claim's insurance estimate PDF
    (the revision named, else the latest rebuild estimate). Nothing is
    saved: the draft is edited, then saved with PATCH as scope_of_work and
    scope_source. A plain def, so reading the PDF runs off the event loop."""
    _require_project(db, current_staff, project_id)
    try:
        return _get_service().draft_scope_from_estimate(
            project_id, str(data.negotiation_id) if data.negotiation_id else None
        )
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception:
        logger.exception(f"Scope draft failed for rebuild project {project_id}")
        raise HTTPException(status_code=500, detail="Could not read the estimate PDF")


@router.post("/rebuild/projects/{project_id}/invoice-preview", response_model=RebuildInvoicePreview)
def preview_invoice_from_estimate(
    project_id: str,
    data: RebuildInvoiceRequest,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """What an invoice made from the claim's insurance estimate (one line per
    room, or for the rooms with the same scope) or its supplement's approved
    amounts will say, with the payments already received and the balance due.
    Nothing is saved."""
    from app.domains.rebuild.estimate_invoice import invoice_source

    _require_project(db, current_staff, project_id)
    service = _get_service()
    try:
        _, plan, source = invoice_source(
            db, service, project_id,
            str(data.negotiation_id) if data.negotiation_id else None,
            str(data.supplement_id) if data.supplement_id else None,
        )
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception:
        logger.exception(f"Invoice preview failed for rebuild project {project_id}")
        raise HTTPException(status_code=500, detail="Could not read the estimate PDF")
    if not plan["lines"]:
        raise HTTPException(
            status_code=422,
            detail="No amounts could be read from this estimate's PDF. Make the invoice on the Invoices page instead.",
        )
    plan["source"] = source
    return plan


@router.post("/rebuild/projects/{project_id}/invoice-from-estimate", response_model=RebuildCompletionDocResponse)
def create_invoice_from_estimate(
    project_id: str,
    data: RebuildInvoiceRequest,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Make the invoice from the claim's insurance estimate, or from what its
    supplement was approved at (Invoices),
    dated the day the work was completed, and keep its PDF as the project's
    Invoice completion document. The completion date is saved on the project."""
    from app.domains.rebuild.estimate_invoice import create_invoice_from_estimate as create

    _require_project(db, current_staff, project_id)
    if not data.completion_date:
        raise HTTPException(status_code=400, detail="Give the date the work was completed")
    try:
        doc = create(
            db, _get_service(), project_id,
            str(data.negotiation_id) if data.negotiation_id else None,
            data.completion_date, current_staff,
            supplement_id=str(data.supplement_id) if data.supplement_id else None,
        )
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Invoice from estimate failed for rebuild project {project_id}")
        raise HTTPException(status_code=500, detail="Could not make the invoice")
    return RebuildCompletionDocResponse.model_validate(doc)


@router.post("/rebuild/projects/{project_id}/docs/{doc_id}/refresh-invoice",
             response_model=RebuildCompletionDocResponse)
def refresh_invoice_pdf(
    project_id: str,
    doc_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Print the document's invoice again as it is now. Reading the document
    does so by itself once the invoice has changed; this does it regardless."""
    from app.domains.rebuild.estimate_invoice import refresh_invoice_pdf as refresh

    _require_doc(db, current_staff, doc_id)
    doc = db.query(RebuildCompletionDoc).filter(RebuildCompletionDoc.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    try:
        refresh(db, doc)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        logger.exception(f"Invoice PDF refresh failed for rebuild doc {doc_id}")
        raise HTTPException(status_code=500, detail="Could not print the invoice again")
    return RebuildCompletionDocResponse.model_validate(doc)


@router.get("/rebuild/projects/{project_id}/docs/bundle")
def download_completion_docs(
    project_id: str,
    format: str = Query("zip", description="zip: each document a file; pdf: one PDF of them all"),
    ids: Optional[str] = Query(None, description="Comma-separated document ids; left out, every document with a file"),
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """The project's completion documents downloaded at once"""
    from urllib.parse import quote

    from starlette.responses import Response

    from app.domains.rebuild import completion_send

    _require_project(db, current_staff, project_id)
    project = db.query(RebuildProject).filter(RebuildProject.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    try:
        _, files, failed = completion_send.collect(
            db, project_id, [i for i in (ids or "").split(",") if i.strip()] or None)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    if failed:
        raise HTTPException(status_code=422, detail=f"Couldn't read {', '.join(failed)}. Open it to check it, or leave it out.")
    if not files:
        raise HTTPException(status_code=404, detail="No completion documents with a file yet")
    address = _get_service()._photo_pdf_address(db, project)
    try:
        if format == "pdf":
            data, mime, name = completion_send.pdf_bundle(files), "application/pdf", completion_send.bundle_name(address, "pdf")
        else:
            data, mime, name = completion_send.zip_bundle(files), "application/zip", completion_send.bundle_name(address, "zip")
    except Exception:
        logger.exception(f"Bundling completion docs failed for rebuild project {project_id}")
        raise HTTPException(status_code=500, detail="Could not put the documents together")
    ascii_name = name.encode("ascii", "ignore").decode("ascii").replace('"', "") or "Completion Documents"
    return Response(content=data, media_type=mime, headers={
        "Content-Disposition": f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(name)}',
        "Cache-Control": "private, no-store",
    })


@router.get("/rebuild/projects/{project_id}/email-info")
def completion_docs_email_info(project_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    """What the email dialog opens with: the mailboxes the person may send
    from, the public adjuster, the carrier's adjusters and the client, a
    subject and a body"""
    from app.domains.rebuild import completion_send

    _require_project(db, current_staff, project_id)
    project = db.query(RebuildProject).filter(RebuildProject.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return completion_send.email_info(
        db, project, staff=current_staff, sender_email=getattr(current_staff, "email", None))


@router.post("/rebuild/projects/{project_id}/send-docs")
def send_completion_docs(
    project_id: str,
    data: Dict[str, Any],
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Email the chosen completion documents (to the public adjuster, the
    carrier's adjuster or anyone); with mark_sent (the default) the checklist
    marks them sent. A plain def, so reading and sending run off the event loop."""
    from app.domains.rebuild import completion_send

    _require_project(db, current_staff, project_id)
    project = db.query(RebuildProject).filter(RebuildProject.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    try:
        return completion_send.send(db, _get_service(), project, data, sender=current_staff)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Emailing completion docs failed for rebuild project {project_id}")
        raise HTTPException(status_code=500, detail=f"Could not send the email: {e}")


@router.delete("/rebuild/projects/{project_id}")
def delete_project(project_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_project(db, current_staff, project_id)
    if not _get_service().delete_project(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return {"success": True}


# ============================================================
# Completion Docs
# ============================================================

@router.get("/rebuild/projects/{project_id}/docs", response_model=List[RebuildCompletionDocResponse])
def list_completion_docs(project_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    _require_project(db, current_staff, project_id)
    return _get_service().get_completion_docs(project_id)


@router.post("/rebuild/projects/{project_id}/docs", response_model=RebuildCompletionDocResponse)
def create_completion_doc(
    project_id: str,
    data: RebuildCompletionDocCreate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_project(db, current_staff, project_id)
    doc_data = data.dict()
    doc_data['project_id'] = project_id
    try:
        return _get_service().create_completion_doc(doc_data)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/rebuild/projects/{project_id}/docs/{doc_id}", response_model=RebuildCompletionDocResponse)
def update_completion_doc(
    project_id: str,
    doc_id: str,
    data: RebuildCompletionDocUpdate,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_doc(db, current_staff, doc_id)
    result = _get_service().update_completion_doc(doc_id, data.dict(exclude_unset=True))
    if not result:
        raise HTTPException(status_code=404, detail="Document not found")
    return result


@router.delete("/rebuild/projects/{project_id}/docs/{doc_id}")
def delete_completion_doc(
    project_id: str,
    doc_id: str,
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    _require_doc(db, current_staff, doc_id)
    if not _get_service().delete_completion_doc(doc_id):
        raise HTTPException(status_code=404, detail="Document not found")
    return {"success": True}


# ============================================================
# Document Generation
# ============================================================

@router.get("/rebuild/projects/{project_id}/available-templates")
def get_available_templates(project_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    """Get contract templates for the project's contractor."""
    _require_project(db, current_staff, project_id)
    return _get_service().get_available_templates(project_id)


@router.get("/rebuild/projects/{project_id}/prefill-data")
def get_prefill_data(project_id: str, db=Depends(get_db), current_staff=Depends(get_current_staff)):
    """Get prefill data for document generation."""
    _require_project(db, current_staff, project_id)
    return _get_service().get_prefill_data(project_id)


@router.post("/rebuild/projects/{project_id}/generate-doc", response_model=RebuildCompletionDocResponse)
def generate_document(
    project_id: str,
    data: Dict[str, Any],
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Generate a filled PDF from a contract template.

    signature_on_file: true signs the client's boxes with their signature on
    file (client/client_signatures.py) instead of an image sent here, once
    `authorized` says the client allowed it; the claim's activity log names
    who did.
    """
    _require_project(db, current_staff, project_id)
    try:
        return _get_service().generate_document(project_id, data, staff_id=getattr(current_staff, 'id', None))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.exception(f"Document generation error for rebuild project {project_id}")
        raise HTTPException(status_code=500, detail=f"Failed to generate document: {e}")


def _upload_loader(upload: UploadFile):
    def load() -> bytes:
        upload.file.seek(0)
        return upload.file.read()
    return load


def _wm_photo_loader(photo):
    """A WM job photo's stored copy (storage keeps up to 1920px); a CompanyCam
    photo never copied there comes from CompanyCam's own URLs"""
    # Read off the row here: load() runs after the session is let go
    stored = {
        'file_path': photo.file_path,
        'storage_file_id': photo.storage_file_id,
        'storage_provider': photo.storage_provider,
    }
    urls = (photo.file_path, photo.storage_web_url)

    def load() -> bytes:
        from app.domains.water_mitigation.api import _stored_photo_bytes

        try:
            return _stored_photo_bytes(stored)
        except DocumentResourceError:
            raise  # Never settle for the 400px copy because memory is short
        except Exception:
            import httpx

            # The original first; the web size (400px) only as a last resort
            for url in urls:
                if url and url.startswith('http'):
                    resp = httpx.get(url, timeout=20, follow_redirects=True)
                    if resp.status_code == 200 and resp.content:
                        return resp.content
            raise
    return load


def _claim_file_loader(record):
    # Read off the row here: load() runs after the session is let go
    stored = SimpleNamespace(url=record.url, storage_provider=record.storage_provider)

    def load() -> bytes:
        from app.domains.pack_calculation.packing_photos import _stored_file_bytes

        data = _stored_file_bytes(stored)
        if not data:
            raise FileNotFoundError(stored.url)
        return data
    return load


def _claim_photo_pages(db, claim_id: str, refs: List[Dict[str, str]]) -> Dict[tuple, tuple]:
    """(source, id) -> (name, load) for the claim's photos among refs: its WM
    jobs' photos not in the trash, and its own image files"""
    from app.domains.file.models import File as FileRecord
    from app.domains.water_mitigation.models import WaterMitigationJob, WMPhoto

    def ids(source):
        out = []
        for ref in refs:
            if ref['source'] == source:
                try:
                    out.append(str(uuid.UUID(ref['id'])))
                except ValueError:
                    pass
        return out

    found: Dict[tuple, tuple] = {}
    wm_ids = ids('wm')
    if wm_ids:
        rows = db.query(WMPhoto).join(
            WaterMitigationJob, WMPhoto.job_id == WaterMitigationJob.id
        ).filter(
            WMPhoto.id.in_(wm_ids),
            WaterMitigationJob.claim_id == str(claim_id),
            WMPhoto.is_trashed.isnot(True),
        ).all()
        for p in rows:
            if not (p.mime_type or '').startswith('video/'):
                found[('wm', str(p.id))] = (p.file_name or 'photo', _wm_photo_loader(p))
    file_ids = ids('claim')
    if file_ids:
        rows = db.query(FileRecord).filter(
            FileRecord.id.in_(file_ids),
            FileRecord.context == 'claim',
            FileRecord.context_id == str(claim_id),
            FileRecord.is_active.isnot(False),
        ).all()
        for f in rows:
            if (f.content_type or '').startswith('image/'):
                found[('claim', str(f.id))] = (f.original_name or 'photo', _claim_file_loader(f))
    return found


# What a photo's room and caption keep: a room name, a short line under the photo
ROOM_MAX = 80
CAPTION_MAX = 160


@router.post("/rebuild/projects/{project_id}/photos-to-pdf", response_model=RebuildCompletionDocResponse)
def photos_to_pdf(
    project_id: str,
    photos: Optional[List[UploadFile]] = File(None),
    pages: str = Form(default="", description=(
        'Page order as JSON: {"upload": n} is the nth uploaded photo, {"source": "wm"|"claim", '
        '"id": ...} a photo of the claim\'s (a WM job photo, or a claim photo). Left out, the uploads in order. '
        'Either may add "room" (the PDF goes room by room, each under its name) and "caption" (printed under it).'
    )),
    rotations: str = Form(default="{}", description="{page index: degrees clockwise}"),
    doc_type: str = Form(default="completion_photo"),
    title: str = Form(default="Completion Photos"),
    db=Depends(get_db),
    current_staff=Depends(get_current_staff),
):
    """Photos to a multi-page PDF: uploaded ones and ones already on the claim
    (the client page's photo sets). A plain def, so the work runs off the event loop."""
    _require_project(db, current_staff, project_id)
    try:
        rotation_map = json.loads(rotations)
        rotation_map = {int(k): int(v) for k, v in rotation_map.items()}
    except (json.JSONDecodeError, ValueError, AttributeError):
        rotation_map = {}

    uploads = list(photos or [])
    try:
        order = json.loads(pages) if pages.strip() else [{'upload': i} for i in range(len(uploads))]
        if not isinstance(order, list):
            raise ValueError
    except (json.JSONDecodeError, ValueError):
        raise HTTPException(status_code=400, detail="pages must be a JSON list")

    refs = []
    for entry in order:
        if not isinstance(entry, dict):
            raise HTTPException(status_code=400, detail="Each page must be an object")
        if 'upload' in entry:
            n = entry['upload']
            if not isinstance(n, int) or not 0 <= n < len(uploads):
                raise HTTPException(status_code=400, detail="A page points at a photo that wasn't uploaded")
        elif entry.get('source') in ('wm', 'claim') and entry.get('id'):
            refs.append({'source': entry['source'], 'id': str(entry['id'])})
        else:
            raise HTTPException(status_code=400, detail="A page is neither an upload nor a claim photo")

    claim_photos = {}
    if refs:
        claim_id = db.query(RebuildProject.claim_id).filter(RebuildProject.id == project_id).scalar()
        claim_photos = _claim_photo_pages(db, str(claim_id), refs)

    def label(entry, key, limit):
        value = entry.get(key)
        return ' '.join(value.split())[:limit] if isinstance(value, str) else ''

    page_list = []
    missing = 0
    for entry in order:
        labels = (label(entry, 'room', ROOM_MAX), label(entry, 'caption', CAPTION_MAX))
        if 'upload' in entry:
            upload = uploads[entry['upload']]
            page_list.append((upload.filename or 'photo.jpg', _upload_loader(upload), *labels))
        else:
            page = claim_photos.get((entry['source'], str(entry['id'])))
            if page is None:
                missing += 1
            else:
                page_list.append((*page, *labels))
    if missing:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{missing} chosen photo{'s are' if missing > 1 else ' is'} no longer on this claim "
                "(trashed or deleted). Remove it from the list and try again."
            ),
        )

    # Everything needed has been read, and the build can take minutes: give the
    # connection back
    db.commit()
    try:
        return _get_service().photos_to_pdf(project_id, page_list, rotation_map, doc_type, title)
    except DocumentResourceError as e:
        raise HTTPException(status_code=503, detail=str(e), headers={"Retry-After": "10"})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Photos to PDF error: {e}")
        raise HTTPException(status_code=500, detail="Failed to create PDF from photos")


# ============================================================
# Document PDF Serve (cloud storage support)
# ============================================================

@router.get("/rebuild/projects/{project_id}/docs/{doc_id}/pdf")
def serve_completion_doc_pdf(project_id: str, doc_id: str):
    """Serve completion doc PDF from cloud or local storage.

    No staff check: the frontend opens this URL directly (no auth header).
    """
    from pathlib import Path

    service = _get_service()
    docs = service.get_completion_docs(project_id)
    doc = next((d for d in docs if str(d.get('id')) == doc_id), None)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")

    from app.domains.client.document_files import inline_response

    # An invoice shows as it is now, not as it was when its PDF was made
    if doc.get('invoice_id'):
        from app.domains.rebuild.estimate_invoice import current_invoice_pdf

        try:
            current = current_invoice_pdf(doc_id)
        except Exception:
            logger.exception(f"Printing the invoice of rebuild doc {doc_id} failed")
            raise HTTPException(status_code=500, detail="Could not print the invoice. Open it again to retry.")
        if current:
            return inline_response(current[0], current[1], "application/pdf")

    file_url = doc.get('file_url', '')
    if not file_url:
        raise HTTPException(status_code=404, detail="No PDF file")

    # Try cloud storage
    if not file_url.startswith('/uploads/'):
        try:
            from app.domains.storage.factory import StorageFactory
            storage = StorageFactory.get_instance()
            pdf_bytes = storage.download(file_url)
            # Saved from the viewer under its name, address and all
            return inline_response(pdf_bytes, doc.get("file_name") or "document.pdf", "application/pdf")
        except Exception:
            pass

    # Fallback to local
    backend_dir = Path(__file__).resolve().parents[3]
    local_path = backend_dir / file_url.lstrip('/')
    if local_path.exists():
        from starlette.responses import FileResponse
        return FileResponse(
            path=str(local_path), media_type="application/pdf",
            filename=doc.get("file_name") or "document.pdf", content_disposition_type="inline",
        )

    raise HTTPException(status_code=404, detail="PDF file not found")
