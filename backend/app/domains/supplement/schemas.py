"""
Supplement domain Pydantic schemas.
"""

from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, validator


# ============================================================
# SupplementRequest schemas
# ============================================================

class SupplementRequestBase(BaseModel):
    request_type: str = "supplement"
    title: str
    reason: Optional[str] = None
    description: Optional[str] = None
    original_amount: float = 0
    supplement_amount: float = 0
    our_estimate_amount: float = 0
    priority: str = "normal"
    submitted_to: Optional[str] = None
    submitted_to_email: Optional[str] = None
    required_estimates: Optional[Dict[str, bool]] = None

    @validator('request_type')
    def validate_request_type(cls, v):
        allowed = ['supplement', 'estimate_request']
        if v not in allowed:
            raise ValueError(
                f"request_type must be one of {allowed}"
            )
        return v


class SupplementRequestCreate(SupplementRequestBase):
    claim_id: UUID
    negotiation_id: Optional[UUID] = None


class SupplementRequestUpdate(BaseModel):
    title: Optional[str] = None
    reason: Optional[str] = None
    description: Optional[str] = None
    original_amount: Optional[float] = None
    supplement_amount: Optional[float] = None
    our_estimate_amount: Optional[float] = None
    status: Optional[str] = None
    priority: Optional[str] = None
    submitted_to: Optional[str] = None
    submitted_to_email: Optional[str] = None
    submitted_date: Optional[datetime] = None
    response_date: Optional[datetime] = None
    response_notes: Optional[str] = None
    document_file_id: Optional[str] = None
    document_file_name: Optional[str] = None
    required_estimates: Optional[Dict[str, bool]] = None
    # Written through to the claim (Claim.insurance_deductible), not the supplement
    deductible: Optional[float] = None
    deductible_discount: Optional[float] = None

    @validator('status')
    def validate_status(cls, v):
        if v is not None:
            allowed = ['identified', 'in_progress', 'submitted', 'under_review', 'approved', 'denied', 'withdrawn']
            if v not in allowed:
                raise ValueError(f"status must be one of {allowed}")
        return v


class SupplementRequestResponse(SupplementRequestBase):
    id: UUID
    claim_id: UUID
    negotiation_id: Optional[UUID] = None
    request_type: str = "supplement"
    difference: float = 0
    status: str
    submitted_date: Optional[datetime] = None
    response_date: Optional[datetime] = None
    response_notes: Optional[str] = None
    document_file_id: Optional[str] = None
    document_file_name: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    # Enriched fields
    claim_number: Optional[str] = None
    insurance_company: Optional[str] = None
    homeowner_name: Optional[str] = None
    property_address: Optional[str] = None
    deductible: Optional[float] = None
    deductible_discount: Optional[float] = None
    wm_company_id: Optional[str] = None
    wm_company_name: Optional[str] = None
    rebuild_company_id: Optional[str] = None
    rebuild_company_name: Optional[str] = None
    wm_jobs: List[Dict[str, Any]] = []
    bid_item_count: int = 0
    followup_count: int = 0

    # What the carrier answered (results.py)
    final_approved_amount: Optional[float] = None
    approved_finalized_at: Optional[datetime] = None
    results: List['SupplementResultResponse'] = []
    review: Optional['SupplementReview'] = None
    # The claim's Rebuild project, which the final approved amount can go on
    rebuild_project: Optional[Dict[str, Any]] = None

    # Nested
    bid_items: List['BidItemEstimateResponse'] = []

    class Config:
        from_attributes = True


# ============================================================
# BidItemEstimate schemas
# ============================================================

class BidItemEstimateBase(BaseModel):
    estimate_type: str = Field(..., description="bathroom | cabinet | packing | roofing | kitchen | flooring | other")
    title: Optional[str] = ""
    description: Optional[str] = None


class BidItemEstimateCreate(BidItemEstimateBase):
    supplement_id: UUID
    bathroom_estimate_id: Optional[UUID] = None
    cabinet_estimate_id: Optional[UUID] = None
    pack_calculation_id: Optional[UUID] = None
    roofing_estimate_id: Optional[UUID] = None
    custom_amount: Optional[float] = None
    custom_document_file_id: Optional[str] = None
    custom_document_file_name: Optional[str] = None
    included_in_xactimate: bool = False


class BidItemEstimateUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    status: Optional[str] = None
    custom_amount: Optional[float] = None
    custom_document_file_id: Optional[str] = None
    custom_document_file_name: Optional[str] = None
    included_in_xactimate: Optional[bool] = None
    sent_to_pa_date: Optional[datetime] = None
    pa_response_date: Optional[datetime] = None
    pa_response_notes: Optional[str] = None


class BidItemEstimateResponse(BidItemEstimateBase):
    id: UUID
    supplement_id: UUID
    bathroom_estimate_id: Optional[UUID] = None
    cabinet_estimate_id: Optional[UUID] = None
    pack_calculation_id: Optional[UUID] = None
    roofing_estimate_id: Optional[UUID] = None
    custom_amount: Optional[float] = None
    custom_document_file_id: Optional[str] = None
    custom_document_file_name: Optional[str] = None
    included_in_xactimate: bool = False
    status: str
    sent_to_pa_date: Optional[datetime] = None
    pa_response_date: Optional[datetime] = None
    pa_response_notes: Optional[str] = None
    created_at: Optional[datetime] = None
    # A public adjuster login may change only items a public adjuster added
    added_by_public_adjuster: bool = False

    class Config:
        from_attributes = True


# ============================================================
# SupplementFollowUp schemas
# ============================================================

class SupplementFollowUpCreate(BaseModel):
    supplement_id: UUID
    followup_type: str = "general"
    contact_method: str = Field(..., description="email | phone | text | in_person")
    contact_name: Optional[str] = None
    contact_email: Optional[str] = None
    summary: Optional[str] = None
    items_needed: Optional[List[Dict[str, Any]]] = None
    request_to_type: Optional[str] = None
    info_status: Optional[str] = None


class SupplementFollowUpUpdate(BaseModel):
    response_received: Optional[bool] = None
    response_date: Optional[datetime] = None
    response_summary: Optional[str] = None
    reply_body_html: Optional[str] = None
    reply_attachment_ids: Optional[List[str]] = None
    items_needed: Optional[List[Dict[str, Any]]] = None
    info_status: Optional[str] = None
    follow_up_count: Optional[int] = None
    last_follow_up_date: Optional[datetime] = None


class SupplementFollowUpResponse(BaseModel):
    id: UUID
    supplement_id: UUID
    followup_type: str = "general"
    contact_method: str
    contact_name: Optional[str] = None
    contact_email: Optional[str] = None
    summary: Optional[str] = None
    items_needed: Optional[List[Dict[str, Any]]] = None
    request_to_type: Optional[str] = None
    info_status: Optional[str] = None
    response_received: bool = False
    response_date: Optional[datetime] = None
    response_summary: Optional[str] = None
    reply_body_html: Optional[str] = None
    reply_attachment_ids: Optional[List[str]] = None
    sent_email_id: Optional[UUID] = None
    follow_up_count: int = 0
    last_follow_up_date: Optional[datetime] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


# ============================================================
# Review results
# ============================================================

ResultOutcome = Literal['approved', 'denied', 'revision_needed']


class SupplementResultLineInput(BaseModel):
    # Left out when the supplement has no bid items: the answer is for all of it
    bid_item_id: Optional[UUID] = None
    outcome: ResultOutcome = 'approved'
    approved_amount: Optional[float] = Field(None, ge=0)


class SupplementResultInput(BaseModel):
    """An answer as entered. bundled_amount is the one figure several items
    were answered with; without it each approved line carries its own."""
    result_date: date
    received_from: Optional[str] = None
    notes: Optional[str] = None
    bundled_amount: Optional[float] = Field(None, ge=0)
    lines: List[SupplementResultLineInput] = Field(..., min_length=1)
    negotiation_id: Optional[UUID] = None
    document_file_id: Optional[str] = None
    document_file_name: Optional[str] = None


class SupplementResultLine(BaseModel):
    bid_item_id: Optional[str] = None
    estimate_type: Optional[str] = None
    title: str = ""
    # What was asked for when the answer came
    requested_amount: float = 0
    outcome: ResultOutcome
    approved_amount: Optional[float] = None


class SupplementResultResponse(BaseModel):
    id: UUID
    supplement_id: UUID
    result_date: date
    received_from: Optional[str] = None
    notes: Optional[str] = None
    bundled_amount: Optional[float] = None
    lines: List[SupplementResultLine] = []
    # None while the answer only asks for a revision
    approved_amount: Optional[float] = None
    negotiation_id: Optional[UUID] = None
    document_file_id: Optional[str] = None
    document_file_name: Optional[str] = None
    created_at: Optional[datetime] = None


class SupplementReviewItem(BaseModel):
    bid_item_id: Optional[str] = None
    estimate_type: Optional[str] = None
    title: str = ""


class SupplementReviewRow(BaseModel):
    """What was sent against what was approved, for one bid item or for the
    items answered in one figure"""
    items: List[SupplementReviewItem]
    requested_amount: float = 0
    approved_amount: Optional[float] = None
    outcome: Literal['approved', 'partial', 'denied', 'revision_needed', 'pending']


class SupplementReview(BaseModel):
    rows: List[SupplementReviewRow] = []
    requested_total: float = 0
    # What was sent for the items with an approved or denied answer
    answered_total: float = 0
    # None until something is approved or denied
    approved_total: Optional[float] = None
    # Items sent, still without an approved or denied answer
    open_count: int = 0


class SupplementFinalApproval(BaseModel):
    amount: float = Field(..., ge=0)
    # Also put it on the Rebuild project as its insurance estimate amount
    update_rebuild: bool = True


# ============================================================
# Dashboard
# ============================================================

class SupplementDashboardStats(BaseModel):
    total: int = 0
    identified: int = 0
    in_progress: int = 0
    submitted: int = 0
    under_review: int = 0
    approved: int = 0
    denied: int = 0
    total_supplement_amount: float = 0
    total_difference: float = 0


# Resolve forward references
SupplementRequestResponse.model_rebuild()
