"""
Estimate domain Pydantic schemas
"""

from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field, validator

from app.common.utils.document_summary import SummaryBlock

# Import Adjustment from invoice schemas (shared)
from app.domains.invoice.schemas import Adjustment


class EstimateSection(BaseModel):
    """Section metadata (title/order/display + optional lump-sum override).
    Items are NOT stored here - they live in the flat items list, grouped by
    primary_group == section title."""
    id: Optional[str] = None
    title: str
    order: Optional[int] = None
    show_subtotal: Optional[bool] = True
    is_lump_sum: Optional[bool] = False
    lump_sum_amount: Optional[float] = None
    taxable: Optional[bool] = True


class PaymentScheduleItem(BaseModel):
    """A single payment milestone in the schedule"""
    label: str = Field(..., description="e.g. 'Deposit', 'Upon Start', 'Upon Completion'")
    type: str = Field("percentage", description="'percentage' or 'fixed'")
    value: float = Field(..., description="Percentage (0-100) or fixed dollar amount")
    due_label: Optional[str] = Field(None, description="e.g. 'Due upon signing', 'Net 30'")
    sort_order: int = Field(0)
    # The schedule's deposit: prints as "<label> Due", then what the schedule
    # leaves as "Remaining Balance", due when balance_due_label says
    is_deposit: bool = Field(False)
    balance_due_label: Optional[str] = Field(None, description="e.g. 'Upon completion'")

    @validator('type')
    def validate_type(cls, v):
        if v not in ('percentage', 'fixed'):
            raise ValueError("type must be 'percentage' or 'fixed'")
        return v


class EstimateItemBase(BaseModel):
    """Base schema for estimate items"""
    # Flexible grouping fields
    primary_group: Optional[str] = None  # 1차 분류
    secondary_group: Optional[str] = None  # 2차 분류
    sort_order: Optional[int] = 0  # 그룹 내 정렬 순서

    # Deprecated but kept for backward compatibility
    room: Optional[str] = None  # Use primary_group/secondary_group instead

    # Item name field - aligned with invoice_items table for consistency
    name: Optional[str] = None  # Item name or identifier (aligned with invoice_items)

    description: str  # Required - this is the actual line item name
    quantity: float = 1.0
    unit: Optional[str] = "ea"
    rate: float = 0.0
    taxable: Optional[bool] = True  # Whether the item is taxable
    category: Optional[str] = None
    note: Optional[str] = None  # Rich text HTML content
    
    # Insurance specific fields
    depreciation_rate: Optional[float] = 0.0
    depreciation_amount: Optional[float] = 0.0
    acv_amount: Optional[float] = 0.0
    rcv_amount: Optional[float] = 0.0


class EstimateItemCreate(EstimateItemBase):
    """Schema for creating estimate items"""
    pass


class EstimateItemUpdate(BaseModel):
    """Schema for updating estimate items"""
    primary_group: Optional[str] = None
    secondary_group: Optional[str] = None
    sort_order: Optional[int] = None
    room: Optional[str] = None  # Deprecated
    name: Optional[str] = None  # Item name or identifier
    description: Optional[str] = None
    quantity: Optional[float] = None
    unit: Optional[str] = None
    rate: Optional[float] = None
    taxable: Optional[bool] = None
    category: Optional[str] = None
    note: Optional[str] = None
    depreciation_rate: Optional[float] = None


class EstimateItemResponse(EstimateItemBase):
    """Response schema for estimate items"""
    id: UUID
    estimate_id: Optional[UUID] = None
    amount: float = 0.0
    taxable: Optional[bool] = True
    tax_rate: float = 0.0
    tax_amount: float = 0.0
    order_index: Optional[int] = None
    primary_group: Optional[str] = None
    secondary_group: Optional[str] = None
    sort_order: Optional[int] = 0
    name: Optional[str] = None  # Item name or identifier
    note: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    
    class Config:
        from_attributes = True


class EstimateBase(BaseModel):
    """Base schema for estimates"""
    estimate_number: Optional[str] = None
    estimate_type: Optional[str] = "standard"  # standard or insurance
    company_id: Optional[UUID] = None
    client_name: Optional[str] = None
    client_address: Optional[str] = None
    client_city: Optional[str] = None
    client_state: Optional[str] = None
    client_zipcode: Optional[str] = None
    client_phone: Optional[str] = None
    client_email: Optional[str] = None
    
    estimate_date: Optional[datetime] = None
    loss_date: Optional[datetime] = None  # Insurance: Date when loss/damage occurred
    valid_until: Optional[datetime] = None
    status: Optional[str] = "draft"
    
    notes: Optional[str] = None
    terms: Optional[str] = None
    
    # Insurance estimate specific fields
    claim_number: Optional[str] = None
    policy_number: Optional[str] = None
    insurance_company: Optional[str] = None
    deductible: Optional[float] = None
    adjuster_name: Optional[str] = None
    adjuster_phone: Optional[str] = None
    adjuster_email: Optional[str] = None
    
    # Financial fields
    subtotal: Optional[float] = None
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments")
    op_percent: Optional[float] = None  # O&P percentage (DEPRECATED: Use adjustments instead)
    op_amount: Optional[float] = None  # O&P amount
    tax_method: Optional[str] = None  # 'percentage' or 'specific'
    tax_rate: Optional[float] = None
    tax_amount: Optional[float] = None
    discount_amount: Optional[float] = None
    total_amount: Optional[float] = None
    
    # Insurance total fields
    depreciation_amount: Optional[float] = None
    acv_amount: Optional[float] = None
    rcv_amount: Optional[float] = None
    
    # Room data for floor plans
    room_data: Optional[Dict[str, Any]] = None

    # Sections data - preserves section structure across save/load
    sections_data: Optional[List[EstimateSection]] = None

    # Document-level lump sum: hides qty/unit/rate/amount for all items and
    # replaces the calculated grand total with lump_sum_document_amount
    is_lump_sum_document: Optional[bool] = False
    lump_sum_document_amount: Optional[float] = None

    # Payment schedule
    payment_schedule: Optional[List[PaymentScheduleItem]] = None
    summary_blocks: Optional[List[SummaryBlock]] = None


class EstimateCreate(EstimateBase):
    """Schema for creating estimates"""
    items: List[EstimateItemCreate] = []


class EstimateUpdate(BaseModel):
    """Schema for updating estimates"""
    estimate_number: Optional[str] = None
    estimate_type: Optional[str] = None  # standard or insurance
    company_id: Optional[UUID] = None  # ✅ Fixed type to match EstimateBase
    company_name: Optional[str] = None
    company_address: Optional[str] = None
    company_city: Optional[str] = None
    company_state: Optional[str] = None
    company_zipcode: Optional[str] = None
    company_phone: Optional[str] = None
    company_email: Optional[str] = None
    client_name: Optional[str] = None
    client_address: Optional[str] = None
    client_city: Optional[str] = None
    client_state: Optional[str] = None
    client_zipcode: Optional[str] = None
    client_phone: Optional[str] = None
    client_email: Optional[str] = None

    estimate_date: Optional[datetime] = None
    loss_date: Optional[datetime] = None  # Insurance: Date when loss/damage occurred
    valid_until: Optional[datetime] = None
    status: Optional[str] = None

    # ✅ Added missing financial fields
    subtotal: Optional[float] = None
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments")
    op_percent: Optional[float] = None  # O&P percentage (DEPRECATED: Use adjustments instead)
    op_amount: Optional[float] = None  # O&P amount
    tax_method: Optional[str] = None  # 'percentage' or 'specific'
    tax_rate: Optional[float] = None
    tax_amount: Optional[float] = None
    discount_amount: Optional[float] = None
    total_amount: Optional[float] = None

    notes: Optional[str] = None
    terms: Optional[str] = None

    # Insurance fields
    claim_number: Optional[str] = None
    policy_number: Optional[str] = None
    insurance_company: Optional[str] = None
    deductible: Optional[float] = None
    adjuster_name: Optional[str] = None
    adjuster_phone: Optional[str] = None
    adjuster_email: Optional[str] = None

    # ✅ Added missing insurance total fields
    depreciation_amount: Optional[float] = None
    acv_amount: Optional[float] = None
    rcv_amount: Optional[float] = None

    # Room data
    room_data: Optional[Dict[str, Any]] = None

    # Sections data - preserves section structure across save/load
    sections_data: Optional[List[EstimateSection]] = None

    # Document-level lump sum: hides qty/unit/rate/amount for all items and
    # replaces the calculated grand total with lump_sum_document_amount
    is_lump_sum_document: Optional[bool] = None
    lump_sum_document_amount: Optional[float] = None

    # Payment schedule
    payment_schedule: Optional[List[PaymentScheduleItem]] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    # Items
    items: Optional[List[EstimateItemCreate]] = None


class EstimateListResponse(BaseModel):
    """Response schema for estimate list"""
    id: UUID
    estimate_number: str
    estimate_type: Optional[str] = "standard"  # standard or insurance
    company_id: Optional[UUID] = None
    client_name: Optional[str] = None
    client_address: Optional[str] = None
    client_city: Optional[str] = None
    total_amount: float
    status: str
    estimate_date: Optional[datetime] = None
    valid_until: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    owner_id: Optional[UUID] = None
    owner_name: Optional[str] = None

    class Config:
        from_attributes = True


class EstimateResponse(BaseModel):
    """Full response schema for estimates"""
    id: UUID
    estimate_number: str
    estimate_type: Optional[str] = "standard"  # standard or insurance
    company_id: Optional[UUID] = None

    # Company info
    company_name: Optional[str] = None
    company_address: Optional[str] = None
    company_city: Optional[str] = None
    company_state: Optional[str] = None
    company_zipcode: Optional[str] = None
    company_phone: Optional[str] = None
    company_email: Optional[str] = None

    # Client info
    client_name: Optional[str] = None
    client_address: Optional[str] = None
    client_city: Optional[str] = None
    client_state: Optional[str] = None
    client_zipcode: Optional[str] = None
    client_phone: Optional[str] = None
    client_email: Optional[str] = None
    
    # Dates
    estimate_date: Optional[datetime] = None
    loss_date: Optional[datetime] = None  # Insurance: Date when loss/damage occurred
    valid_until: Optional[datetime] = None
    status: str = "draft"
    
    # Financial
    subtotal: float = 0.0
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments")
    op_percent: float = 0.0  # O&P percentage (DEPRECATED: Use adjustments instead)
    op_amount: float = 0.0  # O&P amount
    tax_method: Optional[str] = "percentage"  # 'percentage' or 'specific'
    tax_rate: float = 0.0
    tax_amount: float = 0.0
    discount_amount: float = 0.0  # DEPRECATED: Use adjustments instead
    total_amount: float = 0.0
    
    # Insurance specific
    claim_number: Optional[str] = None
    policy_number: Optional[str] = None
    insurance_company: Optional[str] = None
    deductible: Optional[float] = None
    adjuster_name: Optional[str] = None
    adjuster_phone: Optional[str] = None
    adjuster_email: Optional[str] = None
    depreciation_amount: Optional[float] = 0.0
    acv_amount: Optional[float] = 0.0
    rcv_amount: Optional[float] = 0.0
    
    # Additional
    notes: Optional[str] = None
    terms: Optional[str] = None
    room_data: Optional[Dict[str, Any]] = None
    sections_data: Optional[List[EstimateSection]] = None

    # Document-level lump sum
    is_lump_sum_document: Optional[bool] = False
    lump_sum_document_amount: Optional[float] = None

    payment_schedule: Optional[List[PaymentScheduleItem]] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    # Relationships
    items: List[EstimateItemResponse] = []
    
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    
    class Config:
        from_attributes = True


class EstimateNumberResponse(BaseModel):
    """Response schema for generated estimate number"""
    estimate_number: str
    sequence: int
    company_prefix: Optional[str] = None
    year: str
    
    class Config:
        from_attributes = True


class EstimatePDFRequest(BaseModel):
    """Request model for generating PDF preview"""
    estimate_number: str = Field(default_factory=lambda: f"EST-{datetime.now().strftime('%Y%m%d-%H%M%S')}")
    estimate_date: str = Field(default_factory=lambda: datetime.now().strftime("%Y-%m-%d"))
    valid_until: Optional[str] = None

    company: Optional[Dict[str, Any]] = None  # Company info (can be dict or flat fields)
    client: Dict[str, Any]  # Client info

    # Company flat fields (alternative to company dict)
    company_name: Optional[str] = None
    company_address: Optional[str] = None
    company_city: Optional[str] = None
    company_state: Optional[str] = None
    company_zipcode: Optional[str] = None
    company_phone: Optional[str] = None
    company_email: Optional[str] = None
    company_logo: Optional[str] = None

    items: List[Dict[str, Any]] = []
    room_data: Optional[Dict[str, Any]] = None

    # Section metadata (title/order/lump-sum) - used to correctly show a
    # lump-sum section's manual amount as its subtotal in the PDF/preview
    sections: Optional[List[EstimateSection]] = None

    # Document-level lump sum: hides qty/unit/rate/amount for all items and
    # replaces the calculated grand total with lump_sum_document_amount
    is_lump_sum_document: Optional[bool] = False
    lump_sum_document_amount: Optional[float] = None

    # Financial
    subtotal: float = 0
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments")
    op_percent: float = 0  # O&P percentage (DEPRECATED: Use adjustments instead)
    op_amount: float = 0  # O&P amount
    tax_rate: float = 0
    tax_amount: float = 0
    discount_amount: float = 0  # DEPRECATED: Use adjustments instead
    total_amount: float = 0

    # Insurance - can be either nested dict or flat fields
    insurance: Optional[Dict[str, Any]] = None
    insurance_company: Optional[str] = None
    claim_number: Optional[str] = None
    policy_number: Optional[str] = None
    deductible: Optional[float] = None
    depreciation_amount: Optional[float] = 0
    acv_amount: Optional[float] = 0
    rcv_amount: Optional[float] = 0

    notes: Optional[str] = None
    terms: Optional[str] = None

    # Payment schedule
    payment_schedule: Optional[List[PaymentScheduleItem]] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    # Template selection
    template_type: Optional[str] = "estimate"  # "estimate" or "invoice"

    # Whether to render a blank customer signature area at the bottom of the PDF
    include_signature: Optional[bool] = False