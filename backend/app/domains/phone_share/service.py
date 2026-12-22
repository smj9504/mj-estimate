"""
PDFs sent to the app from a phone's share sheet.

A shared PDF joins Attachment Review like an emailed one (an
EmailIngestionLog with no email account): stored, matched to a claim as a
suggestion, and 'pending' until its sender confirms the claim on the page the
shortcut opens. Filing, undoing and reading its amounts are email_ingestion's.
"""

import hashlib
import io
import logging
import re
import secrets
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from app.core.database_factory import get_database
from app.domains.auth import company_scope
from app.domains.email_ingestion.models import EmailIngestionLog
from app.domains.phone_share.models import PhoneShareKey

logger = logging.getLogger(__name__)

MAX_PDF_BYTES = 25 * 1024 * 1024


class ShareRefused(Exception):
    """Why a PDF wasn't taken. `reason` names the page that explains it."""

    def __init__(self, reason: str, detail: str, status_code: int = 400, app_url: Optional[str] = None):
        super().__init__(detail)
        self.reason = reason
        self.detail = detail
        self.status_code = status_code
        self.app_url = app_url


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


# ------------------------------------------------------------------ keys

def create_key(db: Any, staff_id: Any, app_url: str) -> str:
    """A new key for this person; the one before it stops working."""
    key = f"sw_{secrets.token_urlsafe(24)}"
    db.query(PhoneShareKey).filter(PhoneShareKey.staff_id == str(staff_id)).delete()
    db.add(PhoneShareKey(staff_id=str(staff_id), key_hash=_hash(key), app_url=app_url))
    db.commit()
    return key


def delete_key(db: Any, staff_id: Any) -> None:
    db.query(PhoneShareKey).filter(PhoneShareKey.staff_id == str(staff_id)).delete()
    db.commit()


def get_key(db: Any, staff_id: Any) -> Optional[PhoneShareKey]:
    return db.query(PhoneShareKey).filter(PhoneShareKey.staff_id == str(staff_id)).first()


def key_owner(db: Any, key: str):
    """(staff, app_url) of a key, marking it used. Raises ShareRefused for one
    that was replaced or whose owner can no longer sign in."""
    from app.domains.staff.models import Staff

    row = db.query(PhoneShareKey).filter(PhoneShareKey.key_hash == _hash(key.strip())).first()
    staff = db.query(Staff).filter(Staff.id == row.staff_id).first() if row else None
    if staff is None or not staff.is_active or not staff.can_login:
        raise ShareRefused("key", "This upload key doesn't work any more", 401)
    app_url = row.app_url
    row.last_used_at = datetime.now(timezone.utc)
    db.commit()
    return staff, app_url


# ------------------------------------------------------------------ PDFs

def pdf_name(filename: Optional[str]) -> str:
    """The shared file's name; the share sheet can leave the .pdf off"""
    name = re.split(r"[\\/]", filename or "")[-1].strip() or "Shared document"
    return name if name.lower().endswith(".pdf") else f"{name}.pdf"


def _match_by_street(db: Any, staff: Any, text: str) -> Optional[str]:
    """The one client whose house number and street the PDF names. A carrier's
    PDF prints the address under the insured's name, with no label for the
    email matcher's address rule to find."""
    from app.domains.client.models import Client

    lowered = " ".join(text.lower().split())
    rows = company_scope.scoped(
        db.query(Client.id, Client.address), company_scope.client_condition(db, staff)
    ).filter(Client.address.isnot(None)).all()
    named = set()
    for client_id, address in rows:
        words = address.split(",")[0].lower().split()
        if len(words) < 3 or not words[0].isdigit():
            continue
        # "410 Harbor" of "410 Harbor Ln": Ln and Lane are both written
        street = " ".join(words[:-1])
        if street in lowered and re.search(rf"\b{re.escape(street)}\b", lowered):
            named.add(str(client_id))
    return named.pop() if len(named) == 1 else None


def suggest_claim(db: Any, staff: Any, text: str) -> Dict[str, Any]:
    """The client and claim the PDF's text points to, as log fields. Only ones
    the sender may see, and only a suggestion: they confirm it."""
    from app.domains.client.models import Claim
    from app.domains.email_ingestion.matcher import (
        extract_claim_number,
        extract_policy_number,
        match_by_claim_number,
        match_by_policy_number,
    )

    match = None
    claim_number = extract_claim_number(text)
    if claim_number:
        match = match_by_claim_number(db, claim_number)
    if match is None:
        policy_number = extract_policy_number(text)
        if policy_number:
            match = match_by_policy_number(db, policy_number)

    client_id = claim_id = method = confidence = None
    if match and company_scope.can_see_client(db, staff, match.client_id):
        client_id, claim_id = match.client_id, match.claim_id
        method, confidence = match.method, match.confidence
    else:
        client_id = _match_by_street(db, staff, text)
        if client_id:
            method, confidence = "address", 80
    if not client_id:
        return {}

    if claim_id and not company_scope.can_see_claim(db, staff, claim_id):
        claim_id = None
    if not claim_id:
        claims = company_scope.scoped(
            db.query(Claim.id).filter(Claim.client_id == client_id),
            company_scope.claim_condition(db, staff, Claim.id),
        ).limit(2).all()
        # With two claims the sender picks
        claim_id = str(claims[0][0]) if len(claims) == 1 else None
    return {
        "matched_client_id": client_id,
        "matched_claim_id": claim_id,
        "match_method": method,
        "match_confidence": confidence,
    }


def _already_here(db: Any, scope: Any, digest: str) -> Optional[str]:
    """The same PDF, waiting or filed already - shared twice, or emailed too"""
    row = company_scope.scoped(db.query(EmailIngestionLog.id), scope).filter(
        EmailIngestionLog.attachment_hash == digest,
        EmailIngestionLog.status.in_(("pending", "uploaded")),
        EmailIngestionLog.file_id.isnot(None),
        EmailIngestionLog.file_id != "",
    ).order_by(EmailIngestionLog.created_at.desc()).first()
    return str(row[0]) if row else None


def add_pdf(db: Any, staff: Any, scope: Any, filename: Optional[str], data: bytes) -> str:
    """Store a shared PDF for review and return its log's id."""
    from app.domains.email_ingestion.classifier import (
        classify_by_pdf_content,
        extract_pdf_text_first_pages,
    )
    from app.domains.email_ingestion.service import PENDING_FILE_CATEGORY, EmailIngestionService
    from app.domains.file.service import FileService

    if len(data) > MAX_PDF_BYTES:
        raise ShareRefused("size", "The PDF is larger than 25 MB", 413)
    # Some writers put a few bytes before the header
    if b"%PDF-" not in data[:1024]:
        raise ShareRefused("type", "Only PDF files can be shared", 415)

    digest = hashlib.sha256(data).hexdigest()
    existing = _already_here(db, scope, digest)
    if existing:
        return existing

    name = pdf_name(filename)
    text = extract_pdf_text_first_pages(data)
    is_estimate, _, reason = classify_by_pdf_content(text)
    suggestion = suggest_claim(db, staff, text)
    staff_id, staff_name = str(staff.id), staff.full_name
    # Neon drops a connection left idle in a transaction
    db.rollback()

    log_id = str(uuid.uuid4())
    database = get_database()
    file_service = FileService(database)
    try:
        stored = EmailIngestionService(database)._run_upload(
            file_service,
            file_data=io.BytesIO(data),
            original_filename=name,
            content_type="application/pdf",
            context="phone-share",
            context_id=staff_id,
            category=PENDING_FILE_CATEGORY,
            description=f"Shared from a phone by {staff_name}",
            uploaded_by=staff_id,
        )
        file_service.repository.session.commit()
    except Exception as e:
        file_service.repository.session.rollback()
        logger.error(f"Failed to store a shared PDF: {e}")
        raise ShareRefused("failed", "The PDF couldn't be saved. Try again.", 502)
    finally:
        file_service.repository.session.close()

    db.add(EmailIngestionLog(
        id=log_id,
        shared_by_staff_id=staff_id,
        message_id=f"phone-share-{log_id}",
        subject=f"Shared from a phone by {staff_name}",
        received_at=datetime.now(timezone.utc),
        attachment_name=name[:500],
        attachment_hash=digest,
        status="pending",
        is_insurance_estimate=is_estimate,
        classification_reason=reason,
        file_id=stored["id"],
        **suggestion,
    ))
    db.commit()
    return log_id


def shared_pdf(db: Any, log_id: str) -> Optional[Dict[str, Any]]:
    """What the page the shortcut opens shows"""
    from app.domains.client.models import Claim, Client
    from app.domains.email_ingestion.service import PENDING_FILE_CATEGORY
    from app.domains.file.models import File

    log = db.query(EmailIngestionLog).filter(EmailIngestionLog.id == log_id).first()
    if log is None:
        return None
    stored = db.query(File).filter(File.id == log.file_id).first() if log.file_id else None
    client = db.query(Client).filter(
        Client.id == log.matched_client_id
    ).first() if log.matched_client_id else None
    claim = db.query(Claim).filter(
        Claim.id == log.matched_claim_id
    ).first() if log.matched_claim_id else None
    filed = log.status == "uploaded" and stored is not None and stored.category != PENDING_FILE_CATEGORY
    return {
        "log_id": str(log.id),
        "file_name": log.attachment_name or "document.pdf",
        "file_size": stored.size if stored else None,
        "shared_at": log.received_at,
        "status": log.status,
        "is_insurance_estimate": log.is_insurance_estimate,
        "client_id": str(client.id) if client else None,
        "client_name": client.display_name if client else None,
        "claim_id": str(claim.id) if claim else None,
        "claim_number": claim.claim_number if claim else None,
        "match_method": log.match_method,
        "document_type": stored.category if filed else None,
    }
