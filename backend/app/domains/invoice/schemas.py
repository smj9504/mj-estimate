"""
Invoice domain Pydantic schemas
"""

from datetime import date, datetime

# Models below have a field named `date`, which hides the type in their bodies
CalendarDate = date
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, validator

from app.common.utils.document_summary import SummaryBlock


class LineItemImage(BaseModel):
    """Image attached to an invoice line item"""
    id: str
    title: str = ""
    url: str  # base64 data URL or external URL
    order_index: int = 0


# Nested schemas
class CompanyInfo(BaseModel):
    name: str
    address: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zipcode: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    logo: Optional[str] = None
    website: Optional[str] = None


class ClientInfo(BaseModel):
    name: Optional[str] = None  # Optional when client_company_id is provided
    address: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    zipcode: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None


class InsuranceInfo(BaseModel):
    company: Optional[str] = None
    policy_number: Optional[str] = None
    claim_number: Optional[str] = None
    deductible: Optional[float] = None


class Adjustment(BaseModel):
    """Adjustment schema for invoice/estimate (e.g., Holiday Premium, Discount, O&P)"""
    name: str = Field(..., description="Adjustment name (e.g., 'Holiday Premium', 'Discount', 'O&P')")
    percentage: float = Field(0, description="Percentage value (can be positive or negative)")
    fixed_amount: Optional[float] = Field(None, description="Fixed dollar amount (used when percentage is 0)")
    type: str = Field("add", description="Type: 'add' or 'subtract'")
    order: int = Field(1, description="Application order (lower number = applied first)")
    amount: Optional[float] = Field(None, description="Calculated amount (computed, not user input)")
    note: Optional[str] = Field(None, description="Optional note for this adjustment")

    @validator('type', pre=True)
    def validate_type(cls, v):
        # Legacy data may store 'percentage' or 'fixed' as type — map to 'add'
        if v not in ('add', 'subtract'):
            return 'add'
        return v

    @validator('order')
    def validate_order(cls, v):
        if v < 1:
            return 1
        return v


class PaymentRecord(BaseModel):
    """Payment record schema"""
    amount: float = Field(..., description="Payment amount")
    date: Optional[str] = Field(None, description="Payment date (YYYY-MM-DD, optional)")
    method: Optional[str] = Field(None, max_length=2, description="Payment method code (2 chars)")
    reference: Optional[str] = Field(None, description="Payment reference/memo")
    # What the invoice calls the payment in place of "Payment" (an invoice
    # made from an insurance estimate: "Deductible", "ACV payment")
    label: Optional[str] = Field(None, max_length=60, description="Shown on the invoice in place of 'Payment'")
    top_note: Optional[str] = Field(None, description="Top note for receipt")
    bottom_note: Optional[str] = Field(None, description="Bottom note for receipt")
    receipt_number: Optional[str] = Field(None, description="Generated receipt number")

    @validator('amount')
    def validate_amount(cls, v):
        if v <= 0:
            raise ValueError('Payment amount must be positive')
        return v

    @validator('date', pre=True)
    def validate_date_format(cls, v):
        """Validate and convert date to YYYY-MM-DD format"""
        # Allow None/empty values
        if v is None or v == '':
            return None

        if isinstance(v, str):
            # Try to parse various date formats
            try:
                if '-' in v:
                    parts = v.split('-')
                    if len(parts[0]) == 4:  # Already YYYY-MM-DD
                        return v
                    elif len(parts[0]) == 2:  # MM-DD-YYYY
                        month, day, year = parts
                        return f"{year}-{month.zfill(2)}-{day.zfill(2)}"
                elif '/' in v:  # MM/DD/YYYY
                    month, day, year = v.split('/')
                    return f"{year}-{month.zfill(2)}-{day.zfill(2)}"
            except (ValueError, IndexError):
                raise ValueError('Invalid date format. Use YYYY-MM-DD, MM-DD-YYYY, or MM/DD/YYYY')
        return v


class DepositTerms(BaseModel):
    """A deposit still to be paid. Never changes the total."""
    label: str = Field('Deposit', max_length=40, description="'Deposit' or 'Down Payment'")
    type: Literal['percentage', 'fixed'] = 'percentage'
    value: float = Field(0, ge=0, description="Percentage of the total (0-100), or dollars")
    due_label: Optional[str] = Field(None, max_length=100, description="When it's due, e.g. 'Upon signing'")
    balance_due_label: Optional[str] = Field(
        None, max_length=100, description="When the rest is due, in place of the due date"
    )

    @validator('value')
    def validate_percentage(cls, v, values):
        if values.get('type') == 'percentage' and v > 100:
            raise ValueError('A deposit can be at most 100% of the total')
        return v


class InvoiceItemBase(BaseModel):
    name: str
    description: Optional[str] = ''  # Line item description (optional, defaults to empty)
    quantity: float = 1
    unit: str = "ea"
    rate: float = 0
    taxable: Optional[bool] = True

    # Section/Group fields
    primary_group: Optional[str] = None  # Section name
    secondary_group: Optional[str] = None  # Sub-category (optional)
    sort_order: Optional[int] = 0  # Sort order within section

    # Rich text note field for item-specific notes
    note: Optional[str] = None  # HTML content for rich text notes

    # Images attached to this line item
    images: Optional[List[LineItemImage]] = None


class InvoiceItemCreate(InvoiceItemBase):
    # What invoice_items can hold, so one too long is refused saying which it is
    unit: str = Field("ea", max_length=50)
    primary_group: Optional[str] = Field(None, max_length=255)
    secondary_group: Optional[str] = Field(None, max_length=255)

    # Line item integration - reference to line_items library
    line_item_id: Optional[UUID] = None


class InvoiceItemResponse(InvoiceItemBase):
    id: UUID
    invoice_id: Optional[UUID] = None
    amount: float
    taxable: Optional[bool] = True
    order_index: Optional[int] = None

    # Line item integration
    line_item_id: Optional[UUID] = None  # Reference to line_items library
    is_custom_override: Optional[bool] = False
    override_values: Optional[str] = None  # JSON string for override values

    # Section/Group fields (inherited from base but explicitly included for clarity)
    primary_group: Optional[str] = None
    secondary_group: Optional[str] = None
    sort_order: Optional[int] = 0

    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class InvoiceSection(BaseModel):
    """Section model - used for PDF generation and for persisted section
    metadata (create/update/response). `items` is populated for PDF requests;
    for persistence it's typically empty since items live in the flat
    `items` list on the invoice itself, grouped by primary_group == title."""
    id: Optional[str] = None
    title: str
    items: List[InvoiceItemBase] = []
    showSubtotal: Optional[bool] = True
    subtotal: float = 0
    isLumpSum: Optional[bool] = False
    lumpSumAmount: Optional[float] = None
    taxable: Optional[bool] = True


# Main invoice schemas
class InvoiceBase(BaseModel):
    invoice_number: Optional[str] = None
    date: Optional[str] = None  # Accept string dates
    due_date: Optional[str] = None  # Accept string dates
    status: Optional[str] = "draft"
    
    # Either use company_id OR company info
    company_id: Optional[UUID] = None  # For saved companies
    company: Optional[CompanyInfo] = None  # For custom companies
    client: ClientInfo
    client_id: Optional[UUID] = None  # Reference to Client management system
    claim_id: Optional[UUID] = None  # The claim this invoice belongs to
    client_company_id: Optional[UUID] = None  # Optional reference to registered company as client
    show_insurance: Optional[bool] = False
    insurance: Optional[InsuranceInfo] = None

    # Document-level lump sum: hides qty/unit/rate/amount for all items and
    # replaces the calculated grand total with lump_sum_document_amount
    is_lump_sum_document: Optional[bool] = False
    lump_sum_document_amount: Optional[float] = None

    # Tax configuration
    tax_method: Optional[str] = Field("percentage", description="Tax calculation method: 'percentage' or 'specific'")
    tax_rate: Optional[float] = 0
    tax_amount: Optional[float] = 0

    # Adjustments (new flexible system)
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments (e.g., Holiday Premium, Discount, O&P)")
    
    # Other financial fields (deprecated - use adjustments instead, kept for backward compatibility)
    op_percent: Optional[float] = 0  # O&P percentage (DEPRECATED: Use adjustments instead)
    discount: Optional[float] = 0  # Discount (DEPRECATED: Use adjustments instead)
    paid_amount: Optional[float] = 0
    
    # Payment tracking
    payments: Optional[List[PaymentRecord]] = Field(default_factory=list, description="List of payment records")
    show_payment_dates: Optional[bool] = Field(True, description="Whether to show payment dates on invoice")
    balance_due: Optional[float] = 0
    deposit: Optional[DepositTerms] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    # Receipt tracking
    has_receipt: Optional[bool] = Field(False, description="Whether receipt has been generated")
    receipt_number: Optional[str] = Field(None, description="Optional separate receipt number")
    receipt_generated_at: Optional[datetime] = Field(None, description="When receipt was generated")

    @validator('payments')
    def sort_payments_by_date(cls, v):
        """Sort payments by date (oldest to newest), None dates go to end"""
        if v:
            return sorted(v, key=lambda p: (p.date is None, p.date or ''))
        return v

    @validator('tax_method')
    def validate_tax_method(cls, v):
        if v not in ['percentage', 'specific']:
            raise ValueError("tax_method must be 'percentage' or 'specific'")
        return v
    
    @validator('tax_rate')
    def validate_tax_rate(cls, v):
        if v < 0 or v > 100:
            raise ValueError('tax_rate must be between 0 and 100')
        return v
    
    payment_terms: Optional[str] = None
    notes: Optional[str] = None
    
    @validator('date', 'due_date', pre=True)
    def convert_date_format(cls, v):
        """Convert MM-DD-YYYY to YYYY-MM-DD for database storage"""
        if v and isinstance(v, str):
            # Check if it's MM-DD-YYYY format
            if '-' in v and len(v.split('-')) == 3:
                parts = v.split('-')
                # If first part is 4 digits, it's already YYYY-MM-DD
                if len(parts[0]) == 4:
                    return v
                # If first part is 2 digits, assume MM-DD-YYYY
                elif len(parts[0]) == 2 and len(parts[2]) == 4:
                    month, day, year = parts
                    return f"{year}-{month}-{day}"
            # Check if it's MM/DD/YYYY format
            elif '/' in v and len(v.split('/')) == 3:
                month, day, year = v.split('/')
                return f"{year}-{month.zfill(2)}-{day.zfill(2)}"
        return v


class InvoiceCreate(InvoiceBase):
    items: List[InvoiceItemCreate] = []

    # Section metadata (title/order/lump-sum) - preserves section structure
    # across save/load, mirroring Estimate's sections_data
    sections: Optional[List[InvoiceSection]] = None

    # Additional fields from frontend
    subtotal: Optional[float] = None
    total: Optional[float] = None


class InvoiceUpdate(BaseModel):
    invoice_number: Optional[str] = None
    date: Optional[str] = None  # Changed to string
    due_date: Optional[str] = None  # Changed to string
    revised_date: Optional[CalendarDate] = None  # Only a revised invoice has one (see /revise)
    status: Optional[str] = None
    company_id: Optional[UUID] = None  # Add company_id field

    @validator('date', 'due_date', pre=True)
    def convert_date_format(cls, v):
        """Convert MM-DD-YYYY to YYYY-MM-DD for database storage"""
        if v and isinstance(v, str):
            # Check if it's MM-DD-YYYY format
            if '-' in v and len(v.split('-')) == 3:
                parts = v.split('-')
                # If first part is 4 digits, it's already YYYY-MM-DD
                if len(parts[0]) == 4:
                    return v
                # If first part is 2 digits, assume MM-DD-YYYY
                elif len(parts[0]) == 2 and len(parts[2]) == 4:
                    month, day, year = parts
                    return f"{year}-{month}-{day}"
            # Check if it's MM/DD/YYYY format
            elif '/' in v and len(v.split('/')) == 3:
                month, day, year = v.split('/')
                return f"{year}-{month.zfill(2)}-{day.zfill(2)}"
        return v
    
    company: Optional[CompanyInfo] = None
    client: Optional[ClientInfo] = None
    client_id: Optional[UUID] = None  # Reference to Client management system
    claim_id: Optional[UUID] = None  # The claim this invoice belongs to
    client_company_id: Optional[UUID] = None  # Optional reference to registered company as client
    show_insurance: Optional[bool] = None
    insurance: Optional[InsuranceInfo] = None

    # Document-level lump sum: hides qty/unit/rate/amount for all items and
    # replaces the calculated grand total with lump_sum_document_amount
    is_lump_sum_document: Optional[bool] = None
    lump_sum_document_amount: Optional[float] = None

    items: Optional[List[InvoiceItemCreate]] = None

    # Section metadata (title/order/lump-sum) - preserves section structure
    # across save/load, mirroring Estimate's sections_data
    sections: Optional[List[InvoiceSection]] = None

    # Tax configuration
    tax_method: Optional[str] = None
    tax_rate: Optional[float] = None
    tax_amount: Optional[float] = None
    
    # Adjustments (new flexible system)
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments (e.g., Holiday Premium, Discount, O&P)")
    
    # Other financial fields (deprecated - use adjustments instead, kept for backward compatibility)
    op_percent: Optional[float] = None  # O&P percentage (DEPRECATED: Use adjustments instead)
    discount: Optional[float] = None  # Discount (DEPRECATED: Use adjustments instead)
    paid_amount: Optional[float] = None
    
    # Payment tracking
    payments: Optional[List[PaymentRecord]] = None
    show_payment_dates: Optional[bool] = None
    balance_due: Optional[float] = None
    deposit: Optional[DepositTerms] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    @validator('payments')
    def sort_payments_by_date(cls, v):
        """Sort payments by date (oldest to newest), None dates go to end"""
        if v:
            return sorted(v, key=lambda p: (p.date is None, p.date or ''))
        return v

    @validator('tax_method')
    def validate_tax_method(cls, v):
        if v is not None and v not in ['percentage', 'specific']:
            raise ValueError("tax_method must be 'percentage' or 'specific'")
        return v
    
    payment_terms: Optional[str] = None
    notes: Optional[str] = None


class InvoiceListResponse(BaseModel):
    id: UUID
    invoice_number: str
    date: str  # Changed to string
    due_date: Optional[str] = None  # Changed to Optional string
    status: str
    company_id: Optional[UUID] = None
    company_name: str
    client_name: Optional[str] = None
    total: float
    paid_amount: float
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    
    class Config:
        from_attributes = True


class InvoiceResponse(BaseModel):
    id: UUID
    invoice_number: str
    date: str  # Changed to string
    invoice_date: Optional[str] = None  # Added for compatibility
    due_date: Optional[str] = None  # Changed to Optional string
    status: str

    # Revisions: version 1 is the invoice as first made; each revision adds one
    version: Optional[int] = 1
    revised_date: Optional[CalendarDate] = None

    # Company info
    company_id: Optional[UUID] = None  # Added company_id
    company_name: str
    company_address: Optional[str]
    company_city: Optional[str]
    company_state: Optional[str]
    company_zipcode: Optional[str]
    company_phone: Optional[str]
    company_email: Optional[str]
    company_logo: Optional[str]
    
    # Client info
    client_id: Optional[UUID] = None  # Reference to Client management system
    claim_id: Optional[UUID] = None  # The claim this invoice belongs to
    client_name: Optional[str] = None
    client_company_id: Optional[UUID] = None  # Optional reference to registered company
    client_address: Optional[str]
    client_city: Optional[str]
    client_state: Optional[str]
    client_zipcode: Optional[str]
    client_phone: Optional[str]
    client_email: Optional[str]
    
    # Insurance info
    show_insurance: Optional[bool] = False
    insurance_company: Optional[str]
    insurance_policy_number: Optional[str]
    insurance_claim_number: Optional[str]
    insurance_deductible: Optional[float]

    # Document-level lump sum
    is_lump_sum_document: Optional[bool] = False
    lump_sum_document_amount: Optional[float] = None

    # Financial
    subtotal: float
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments")
    op_percent: Optional[float] = 0  # O&P percentage (DEPRECATED: Use adjustments instead)
    tax_method: Optional[str] = "percentage"
    tax_rate: float
    tax_amount: float
    discount: float
    discount_amount: Optional[float] = None  # Added for compatibility (DEPRECATED: Use adjustments instead)
    total: float
    total_amount: Optional[float] = None  # Added for compatibility
    paid_amount: float
    
    # Payment tracking
    payments: Optional[List[PaymentRecord]] = Field(default_factory=list)
    show_payment_dates: Optional[bool] = True
    balance_due: Optional[float] = 0
    deposit: Optional[DepositTerms] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    # Receipt tracking
    has_receipt: Optional[bool] = False
    receipt_number: Optional[str] = None
    receipt_generated_at: Optional[datetime] = None

    # Additional
    payment_terms: Optional[str]
    notes: Optional[str]

    # Section metadata (title/order/lump-sum)
    sections: Optional[List[InvoiceSection]] = None

    # Relationships
    items: List[InvoiceItemResponse] = []

    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    
    class Config:
        from_attributes = True


class InvoicePDFRequest(BaseModel):
    """Request model for generating PDF preview"""
    invoice_number: str = Field(default_factory=lambda: f"INV-{datetime.now().strftime('%Y%m%d-%H%M%S')}")
    date: str = Field(default_factory=lambda: datetime.now().strftime("%Y-%m-%d"))
    due_date: str = Field(default_factory=lambda: datetime.now().strftime("%Y-%m-%d"))
    # A revised invoice prints "Revised: <date>" and is due upon receipt
    revised_date: Optional[str] = None

    company: CompanyInfo
    client: ClientInfo
    insurance: Optional[InsuranceInfo] = None

    # Document-level lump sum: hides qty/unit/rate/amount for all items and
    # replaces the calculated grand total with lump_sum_document_amount
    is_lump_sum_document: Optional[bool] = False
    lump_sum_document_amount: Optional[float] = None

    items: List[InvoiceItemBase] = []
    sections: Optional[List[InvoiceSection]] = []  # Grouped items by section

    subtotal: float = 0
    adjustments: Optional[List[Adjustment]] = Field(default_factory=list, description="List of adjustments")
    op_percent: Optional[float] = 0  # O&P percentage (DEPRECATED: Use adjustments instead)
    tax_method: Optional[str] = "percentage"
    tax_rate: float = 0
    tax_amount: float = 0
    discount: float = 0  # DEPRECATED: Use adjustments instead
    total: float = 0
    paid_amount: float = 0
    
    # Payment tracking for PDF
    payments: Optional[List[PaymentRecord]] = Field(default_factory=list)
    show_payment_dates: Optional[bool] = True
    balance_due: Optional[float] = 0
    deposit: Optional[DepositTerms] = None
    summary_blocks: Optional[List[SummaryBlock]] = None

    payment_terms: Optional[str] = None
    notes: Optional[str] = None


class InvoiceReviseRequest(BaseModel):
    """Start the invoice's next version"""
    revised_date: Optional[CalendarDate] = Field(None, description="Printed as 'Revised: <date>' (default: today)")


class InvoiceVersionResponse(BaseModel):
    """One version of an invoice; the current one is the invoice itself"""
    version: int
    revised_date: Optional[CalendarDate] = None  # None for the original
    total: float = 0
    is_current: bool = False
    frozen_at: Optional[datetime] = None  # When it was revised and so stopped changing


class InvoiceNumberResponse(BaseModel):
    """Response model for invoice number generation"""
    invoice_number: str
    sequence: int
    company_code: Optional[str] = None
    year: str