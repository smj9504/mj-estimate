"""
Phone share API: the iPhone shortcut's upload, its key, and the PDF it sent.

The upload answers a refusal with JSON holding a `url` too. The shortcut
doesn't look at the status code: it opens whatever `url` it is given, so the
person sees why on a page instead of a silent failure.
"""

import logging
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

from app.core.config import settings
from app.core.database_factory import get_db_session as get_db
from app.domains.auth.dependencies import get_current_staff
from app.domains.contract.api import _signing_link_origin
from app.domains.email_ingestion.api import mail_scope, require_visible_log
from app.domains.email_ingestion.models import EmailIngestionLog
from app.domains.phone_share import service
from app.domains.phone_share.schemas import (
    PhoneShareKeyCreated,
    PhoneShareKeyStatus,
    SharedPdf,
)
from app.domains.staff.models import Staff

logger = logging.getLogger(__name__)

router = APIRouter()


@router.post("")
def share_pdf(
    key: str = Form(""),
    file: Optional[List[UploadFile]] = File(None),
    db=Depends(get_db),
):
    """Take a PDF from the shortcut. No login: the key says whose it is.

    A plain def: reading the PDF and storing it run on a worker thread."""
    app_url = settings.FRONTEND_URL.rstrip("/")
    try:
        staff, app_url = service.key_owner(db, key)
        if not file:
            raise service.ShareRefused("type", "No file was sent")
        if len(file) > 1:
            raise service.ShareRefused("many", "Share one PDF at a time")
        data = file[0].file.read(service.MAX_PDF_BYTES + 1)
        log_id = service.add_pdf(
            db, staff, mail_scope(db, staff, EmailIngestionLog), file[0].filename, data
        )
    except service.ShareRefused as e:
        return JSONResponse(
            {"detail": e.detail, "url": f"{app_url}/share/failed/{e.reason}"},
            status_code=e.status_code,
        )
    except Exception as e:
        logger.error(f"Phone share failed: {type(e).__name__}: {e}")
        return JSONResponse(
            {"detail": "The PDF couldn't be saved. Try again.", "url": f"{app_url}/share/failed/failed"},
            status_code=500,
        )
    return {"url": f"{app_url}/share/{log_id}"}


@router.get("/key", response_model=PhoneShareKeyStatus)
def get_key(current_staff: Staff = Depends(get_current_staff), db=Depends(get_db)):
    """Whether the caller has a key, and when it was last used"""
    row = service.get_key(db, current_staff.id)
    if row is None:
        return PhoneShareKeyStatus(has_key=False)
    return PhoneShareKeyStatus(
        has_key=True, created_at=row.created_at, last_used_at=row.last_used_at
    )


@router.post("/key", response_model=PhoneShareKeyCreated)
def create_key(
    request: Request,
    current_staff: Staff = Depends(get_current_staff),
    db=Depends(get_db),
):
    """Make the caller's key, replacing the one they had"""
    app_url = _signing_link_origin(request.headers.get("origin"))
    return PhoneShareKeyCreated(key=service.create_key(db, current_staff.id, app_url))


@router.delete("/key", status_code=204)
def delete_key(current_staff: Staff = Depends(get_current_staff), db=Depends(get_db)):
    """Turn the caller's shortcut off"""
    service.delete_key(db, current_staff.id)


@router.get("/{log_id}", response_model=SharedPdf)
def get_shared_pdf(
    log_id: str,
    current_staff: Staff = Depends(get_current_staff),
    db=Depends(get_db),
):
    """A shared PDF and the claim suggested for it"""
    require_visible_log(db, current_staff, log_id)
    shared = service.shared_pdf(db, log_id)
    if shared is None:
        raise HTTPException(status_code=404, detail="Shared PDF not found")
    return shared
