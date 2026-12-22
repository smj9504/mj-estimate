"""
Email Ingestion Pydantic schemas for API request/response.
"""

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field


# ============================================================
# EmailAccount schemas
# ============================================================

PROVIDER_PRESETS = {
    "gmail": {"imap_server": "imap.gmail.com", "imap_port": 993, "use_ssl": True},
    "outlook": {"imap_server": "outlook.office365.com", "imap_port": 993, "use_ssl": True},
    "yahoo": {"imap_server": "imap.mail.yahoo.com", "imap_port": 993, "use_ssl": True},
    "custom": {},
}


class EmailAccountBase(BaseModel):
    display_name: str
    email_address: str
    provider_type: str = Field("gmail", description="gmail | outlook | yahoo | custom")
    imap_server: str = "imap.gmail.com"
    imap_port: int = 993
    use_ssl: bool = True
    username: str
    company_id: Optional[UUID] = None
    sender_name: Optional[str] = None
    sender_phone: Optional[str] = None
    can_send: bool = True
    is_active: bool = True
    auto_schedule: Optional[str] = None
    # Send-only providers (e.g. Resend) have no IMAP endpoint; set these to
    # override the provider_type preset when provider_type == "custom".
    smtp_server: Optional[str] = None
    smtp_port: Optional[int] = None


class EmailAccountCreate(EmailAccountBase):
    password: str  # Plain text, will be encrypted before storage


class EmailAccountUpdate(BaseModel):
    display_name: Optional[str] = None
    email_address: Optional[str] = None
    provider_type: Optional[str] = None
    imap_server: Optional[str] = None
    imap_port: Optional[int] = None
    use_ssl: Optional[bool] = None
    username: Optional[str] = None
    password: Optional[str] = None  # Only update if provided
    company_id: Optional[UUID] = None
    sender_name: Optional[str] = None
    sender_phone: Optional[str] = None
    can_send: Optional[bool] = None
    is_active: Optional[bool] = None
    auto_schedule: Optional[str] = None
    smtp_server: Optional[str] = None
    smtp_port: Optional[int] = None


class EmailAccountResponse(BaseModel):
    id: UUID
    display_name: str
    email_address: str
    provider_type: str
    imap_server: str
    imap_port: int
    use_ssl: bool
    username: str
    auth_method: str = "password"
    company_id: Optional[UUID] = None
    company_name: Optional[str] = None
    owner_staff_id: Optional[UUID] = None
    sender_name: Optional[str] = None
    sender_phone: Optional[str] = None
    can_send: bool = True
    is_active: bool
    auto_schedule: Optional[str] = None
    smtp_server: Optional[str] = None
    smtp_port: Optional[int] = None
    last_synced_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class EmailAccountOAuthConnect(BaseModel):
    """Request to connect an email account via Google OAuth"""
    code: str = Field(..., description="OAuth authorization code")
    company_id: Optional[UUID] = None
    sender_name: Optional[str] = None
    sender_phone: Optional[str] = None


class EmailAccountTestResponse(BaseModel):
    success: bool
    message: str
    inbox_count: Optional[int] = None


# ============================================================
# EmailIngestionLog schemas
# ============================================================

class IngestionLogResponse(BaseModel):
    id: UUID
    # None for a PDF shared from a phone, which has shared_by_staff_id
    email_account_id: Optional[UUID] = None
    shared_by_staff_id: Optional[UUID] = None
    message_id: str
    subject: Optional[str] = None
    sender: Optional[str] = None
    received_at: Optional[datetime] = None
    attachment_name: Optional[str] = None
    status: str
    is_insurance_estimate: Optional[bool] = None
    classification_reason: Optional[str] = None
    matched_client_id: Optional[UUID] = None
    matched_claim_id: Optional[UUID] = None
    match_method: Optional[str] = None
    match_confidence: Optional[int] = None
    claim_created: bool = False
    negotiation_id: Optional[UUID] = None
    file_id: Optional[str] = None
    skip_reason: Optional[str] = None
    error_message: Optional[str] = None
    reviewed_by: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    created_at: Optional[datetime] = None

    # Joined fields (populated by service)
    client_name: Optional[str] = None
    client_address: Optional[str] = None
    claim_number: Optional[str] = None
    account_email: Optional[str] = None
    file_name: Optional[str] = None
    file_size: Optional[int] = None
    file_content_type: Optional[str] = None
    # What the reviewer filed the attachment as - the stored file's category
    # once confirmed, None while it is still pending
    document_type: Optional[str] = None

    class Config:
        from_attributes = True


# What a confirmed attachment is to its claim. Only the carrier's estimate
# becomes a negotiation revision; the rest are filed on the claim as-is.
# Mirrored by frontend/src/constants/claimDocumentTypes.ts.
ClaimDocumentType = Literal[
    "insurance-estimate",
    "scope-of-loss",
    "carrier-letter",
    "proof-of-loss",
    "photo-report",
    "sketch",
    "report",
    "contract",
    "invoice",
    "other",
]

ESTIMATE_DOCUMENT_TYPE = "insurance-estimate"


class ManualAssignRequest(BaseModel):
    client_id: UUID
    claim_id: Optional[UUID] = None
    create_claim: bool = False
    claim_number: Optional[str] = None
    reviewed_by: Optional[str] = None
    document_type: ClaimDocumentType = ESTIMATE_DOCUMENT_TYPE


class SkipRequest(BaseModel):
    reason: str
    reviewed_by: Optional[str] = None


class PollResponse(BaseModel):
    account_id: UUID
    account_email: str
    emails_found: int
    processed: int
    uploaded: int
    # Matched and queued for review; the revision is created on confirm.
    pending: int = 0
    skipped: int
    duplicates: int
    errors: int
    # All inbound messages scanned / newly stored in received_emails
    emails_scanned: int = 0
    emails_saved: int = 0


class BatchPollResponse(BaseModel):
    accounts_polled: int
    results: List[PollResponse]
    total_processed: int
    total_uploaded: int
    total_pending: int = 0
    total_saved: int = 0


class IngestionStatsResponse(BaseModel):
    total: int
    uploaded: int
    pending: int
    skipped: int
    failed: int
    duplicates: int


# ============================================================
# Received email schemas (all inbound mail)
# ============================================================

class ReceivedEmailResponse(BaseModel):
    id: UUID
    email_account_id: UUID
    account_email: Optional[str] = None
    message_id: str
    in_reply_to: Optional[str] = None
    subject: Optional[str] = None
    sender: Optional[str] = None
    to_addresses: Optional[str] = None
    cc_addresses: Optional[str] = None
    received_at: Optional[datetime] = None
    snippet: Optional[str] = None
    attachment_names: List[str] = []
    matched_client_id: Optional[UUID] = None
    matched_claim_id: Optional[UUID] = None
    match_method: Optional[str] = None
    match_confidence: Optional[int] = None
    matched_wm_job_id: Optional[UUID] = None
    client_name: Optional[str] = None
    claim_number: Optional[str] = None
    created_at: Optional[datetime] = None


class ReceivedEmailDetailResponse(ReceivedEmailResponse):
    body_text: Optional[str] = None
    body_html: Optional[str] = None


class ReceivedEmailListResponse(BaseModel):
    items: List[ReceivedEmailResponse]
    total: int


class ReceivedEmailAssignRequest(BaseModel):
    # None unlinks the email from its claim
    claim_id: Optional[UUID] = None


class ReceivedAttachmentResponse(BaseModel):
    """One file on a received email (EmailIngestionService.get_received_attachments)"""
    # pdf: a PDF's review log | file: another file kept with claim mail |
    # missing: a name with no stored file
    kind: Literal["pdf", "file", "missing"]
    name: str
    log_id: Optional[str] = None
    # Opens it through /received/{id}/files/{file_id}; null when not stored
    file_id: Optional[str] = None
    size: Optional[int] = None
    content_type: Optional[str] = None
    # The review log's status (PDFs only)
    status: Optional[str] = None
    # What it was filed on the claim as, once filed
    document_type: Optional[str] = None
    is_insurance_estimate: Optional[bool] = None
    note: Optional[str] = None
    # Filed on the claim: undo puts it back to waiting for review
    can_unfile: bool = False
    # The estimate revision it became; undo deletes it
    revision_number: Optional[int] = None
    # Waiting for review: can be filed on the claim
    can_file: bool = False


class EstimateExtractionResponse(BaseModel):
    """A stored attachment read as an insurance estimate, for the claim's
    Add revision dialog (same shape as its PDF upload's result)"""
    sections: List[Dict[str, Any]]
    totals: Dict[str, Any]
    validation: Dict[str, Any]
    file_id: str
    file_name: str


class InboxCheckError(BaseModel):
    account: str
    error: str


class InboxCheckResponse(BaseModel):
    """An on-demand search of the connected inboxes"""
    checked_at: datetime
    accounts_checked: int
    # Messages newly stored, on this claim or another one
    saved: int
    # Of those, the ones filed on the claim checked
    new_on_claim: Optional[int] = None
    errors: List[InboxCheckError] = []
    # Why nothing was searched, when nothing was
    skipped_reason: Optional[str] = None
    # Stored on the claim as its last check; null when no inbox was searched
    inbox_checked_at: Optional[datetime] = None
