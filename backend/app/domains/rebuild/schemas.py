"""
Rebuild domain Pydantic schemas.
"""

from datetime import date, datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field


# ============================================================
# RebuildContractor schemas
# ============================================================

class RebuildContractorBase(BaseModel):
    company_name: str
    contact_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    specialty: Optional[str] = None
    license_number: Optional[str] = None
    insurance_info: Optional[str] = None
    notes: Optional[str] = None


class RebuildContractorCreate(RebuildContractorBase):
    doc_config: Optional[Dict[str, Any]] = None


class RebuildContractorUpdate(BaseModel):
    company_name: Optional[str] = None
    contact_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    specialty: Optional[str] = None
    license_number: Optional[str] = None
    insurance_info: Optional[str] = None
    doc_config: Optional[Dict[str, Any]] = None
    is_active: Optional[bool] = None
    notes: Optional[str] = None


class RebuildContractorResponse(RebuildContractorBase):
    id: UUID
    doc_config: Optional[Dict[str, Any]] = None
    is_active: bool = True
    project_count: int = 0
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


# ============================================================
# RebuildProject schemas
# ============================================================

class RebuildProjectBase(BaseModel):
    title: str
    description: Optional[str] = None
    scope_of_work: Optional[str] = None
    property_address: Optional[str] = None
    priority: str = "normal"


class RebuildProjectCreate(RebuildProjectBase):
    claim_id: UUID
    contractor_id: Optional[UUID] = None
    start_date: Optional[datetime] = None
    estimated_completion: Optional[datetime] = None
    insurance_estimate_amount: Optional[float] = 0
    contract_amount: Optional[float] = 0


class RebuildProjectUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    scope_of_work: Optional[str] = None
    property_address: Optional[str] = None
    contractor_id: Optional[UUID] = None
    status: Optional[str] = None
    start_date: Optional[datetime] = None
    estimated_completion: Optional[datetime] = None
    actual_completion: Optional[datetime] = None
    insurance_estimate_amount: Optional[float] = None
    contract_amount: Optional[float] = None
    final_invoice_amount: Optional[float] = None
    coc_sent: Optional[bool] = None
    invoice_sent: Optional[bool] = None
    photos_sent: Optional[bool] = None
    docs_sent_to: Optional[str] = None
    docs_sent_date: Optional[datetime] = None
    docs_acknowledged: Optional[bool] = None
    docs_acknowledged_date: Optional[datetime] = None
    priority: Optional[str] = None
    notes: Optional[str] = None
    customer_managed: Optional[bool] = None
    # Set with scope_of_work when the scope was drafted from an estimate; None when typed by hand
    scope_source: Optional[Dict[str, Any]] = None


class RebuildWMJobRef(BaseModel):
    """A water mitigation job on the project's claim: one of the claim's photo sets"""
    id: str
    property_address: Optional[str] = None
    company_name: Optional[str] = None
    companycam_project_id: Optional[str] = None


class RebuildCompanyRef(BaseModel):
    id: str
    name: str


class RebuildProjectResponse(RebuildProjectBase):
    id: UUID
    claim_id: UUID
    contractor_id: Optional[UUID] = None
    status: str
    start_date: Optional[datetime] = None
    estimated_completion: Optional[datetime] = None
    actual_completion: Optional[datetime] = None
    insurance_estimate_amount: float = 0
    contract_amount: float = 0
    final_invoice_amount: float = 0
    coc_sent: bool = False
    invoice_sent: bool = False
    photos_sent: bool = False
    docs_sent_to: Optional[str] = None
    docs_sent_date: Optional[datetime] = None
    docs_acknowledged: bool = False
    docs_acknowledged_date: Optional[datetime] = None
    customer_managed: bool = False
    scope_source: Optional[Dict[str, Any]] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    # Enriched
    claim_number: Optional[str] = None
    insurance_company: Optional[str] = None
    client_name: Optional[str] = None
    client_id: Optional[str] = None
    contractor_name: Optional[str] = None
    rebuild_company_id: Optional[str] = None
    rebuild_company_name: Optional[str] = None
    completion_doc_count: int = 0
    # Detail only: the claim's WM jobs, whose photos the completion PDF can use
    wm_jobs: List[RebuildWMJobRef] = []
    # Detail only: the companies that did the claim's water mitigation, shown
    # read-only (they come from the claim, not the project)
    wm_companies: List[RebuildCompanyRef] = []

    # Nested
    contractor: Optional[RebuildContractorResponse] = None
    completion_docs: List['RebuildCompletionDocResponse'] = []

    class Config:
        from_attributes = True


# ============================================================
# RebuildCompletionDoc schemas
# ============================================================

class RebuildCompletionDocCreate(BaseModel):
    project_id: UUID
    doc_type: str = Field(..., description="coc | invoice | completion_photo | warranty | permit | lien_waiver | other")
    title: str
    description: Optional[str] = None
    file_id: Optional[str] = None
    file_name: Optional[str] = None
    file_url: Optional[str] = None
    mime_type: Optional[str] = "application/pdf"


class RebuildCompletionDocUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    file_id: Optional[str] = None
    file_name: Optional[str] = None
    file_url: Optional[str] = None
    status: Optional[str] = None


class RebuildCompletionDocResponse(BaseModel):
    id: UUID
    project_id: UUID
    doc_type: str
    title: str
    description: Optional[str] = None
    file_id: Optional[str] = None
    file_name: Optional[str] = None
    file_url: Optional[str] = None
    mime_type: Optional[str] = None
    status: str = "draft"
    # The invoice this is the PDF of (made from the estimate)
    invoice_id: Optional[UUID] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class RebuildScopeDraftRequest(BaseModel):
    """Which estimate revision to draft from; left out, the claim's latest rebuild estimate"""
    negotiation_id: Optional[UUID] = None


class RebuildScopeTrade(BaseModel):
    trade: str
    items: List[str] = []


class RebuildScopeArea(BaseModel):
    level: Optional[str] = None
    name: str
    trades: List[RebuildScopeTrade] = []


class RebuildScopeDraftResponse(BaseModel):
    """A rough scope of work read from an estimate PDF; nothing is saved"""
    text: str
    areas: List[RebuildScopeArea] = []
    line_count: int = 0
    # Lines left out: water mitigation, what every job has (contents, protection, debris, cleaning, supervision, permits), labor minimums
    skipped_count: int = 0
    # {negotiation_id, label, drafted_at}: save it with the text as scope_source
    source: Dict[str, Any]


class RebuildInvoiceRequest(BaseModel):
    """Which estimate revision to bill from (else the latest rebuild
    estimate), or the supplement whose approved amounts to bill;
    completion_date is the invoice's date and the project's actual completion"""
    negotiation_id: Optional[UUID] = None
    supplement_id: Optional[UUID] = None
    completion_date: Optional[date] = None


class RebuildInvoiceLine(BaseModel):
    name: str
    description: str = ""
    amount: float


class RebuildInvoicePayment(BaseModel):
    label: str
    amount: float


class RebuildInvoicePreview(BaseModel):
    """What an invoice made from the estimate will say; nothing is saved"""
    source: Dict[str, Any]
    lines: List[RebuildInvoiceLine] = []
    total: float = 0
    payments: List[RebuildInvoicePayment] = []
    balance_due: float = 0
    # Where the estimate's own figures couldn't be read or don't add up
    warnings: List[str] = []


class RebuildProjectListResponse(BaseModel):
    """One page of projects and how many match in all"""
    items: List[RebuildProjectResponse] = []
    total: int = 0
    page: int = 1
    page_size: int = 20


# ============================================================
# Dashboard
# ============================================================

class RebuildDashboardStats(BaseModel):
    total_projects: int = 0
    pending: int = 0
    assigned: int = 0
    in_progress: int = 0
    completed: int = 0
    docs_sent: int = 0
    total_contract_amount: float = 0
    total_contractors: int = 0
    # Projects the customer builds with their own contractor; none of the
    # figures above count them
    customer_managed: int = 0
