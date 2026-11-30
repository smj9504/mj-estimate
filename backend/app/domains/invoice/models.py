"""
Invoice domain models
"""

from sqlalchemy import (
    DECIMAL,
    JSON,
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import deferred, relationship
from sqlalchemy.sql import func

from app.core.base_models import BaseModel
from app.core.database_factory import Base
from app.core.database_types import UUIDType  # UUID 타입 임포트 추가


class Invoice(Base, BaseModel):
    __tablename__ = "invoices"
    __table_args__ = (
        Index('ix_invoice_number_version', 'invoice_number', 'version'),
        {'extend_existing': True}
    )

    invoice_number = Column(String(50), nullable=False, index=True)
    version = Column(Integer, default=1, nullable=False)
    is_latest = Column(Boolean, default=True, nullable=False)
    company_id = Column(UUIDType(), ForeignKey("companies.id"))  # String → UUIDType으로 수정

    # The person who manages this invoice; only they (and super admins) see it
    owner_id = Column(UUIDType(), ForeignKey("staff.id", ondelete="SET NULL"), nullable=True, index=True)

    # Client/Claim linkage (new: links to Client management system)
    client_id = Column(UUIDType(), ForeignKey("clients.id", ondelete="SET NULL"), nullable=True)
    claim_id = Column(UUIDType(), ForeignKey("claims.id", ondelete="SET NULL"), nullable=True)

    client_name = Column(String(255), nullable=True)  # Optional when client_company_id is provided
    client_company_id = Column(UUIDType(), ForeignKey("companies.id"), nullable=True)  # Optional reference to registered company
    client_address = Column(Text)
    client_city = Column(String(100))
    client_state = Column(String(50))
    client_zipcode = Column(String(20))
    client_phone = Column(String(50))
    client_email = Column(String(255))
    
    invoice_date = Column(DateTime(timezone=True), default=func.now())
    due_date = Column(DateTime(timezone=True))
    # Set once the invoice is revised: the PDF prints "Revised: <date>" under
    # the date of issue and "Due upon receipt" in place of the due date.
    # `version` counts the revisions; earlier versions live in InvoiceRevision.
    revised_date = Column(Date, nullable=True)
    status = Column(String(50), default="pending")  # pending, paid, overdue, cancelled
    
    subtotal = Column(DECIMAL(15, 2), default=0)
    adjustments = Column(JSON, default=list)  # List of adjustments (new flexible system)
    op_percent = Column(DECIMAL(5, 2), default=0)  # O&P percentage (DEPRECATED: Use adjustments instead)
    tax_method = Column(String(50), default="percentage")  # 'percentage' or 'specific'
    tax_rate = Column(DECIMAL(5, 2), default=0)
    tax_amount = Column(DECIMAL(15, 2), default=0)
    discount_amount = Column(DECIMAL(15, 2), default=0)  # DEPRECATED: Use adjustments instead
    total_amount = Column(DECIMAL(15, 2), default=0)
    
    # Payment tracking
    payments = Column(JSON, default=list)  # Array of payment records
    show_payment_dates = Column(Boolean, default=True)
    balance_due = Column(DECIMAL(15, 2), default=0)

    # A deposit still to be paid: {type, value, due_label, balance_due_label}, or
    # None. Never changes the total; see app/common/utils/deposit.py
    deposit = Column(JSON)

    # The summary printed below the totals (a list of blocks), or None/[]. Never
    # changes the total; see app/common/utils/document_summary.py
    summary_blocks = Column(JSON)

    # Receipt tracking
    has_receipt = Column(Boolean, default=False)  # Indicates if receipt has been generated
    receipt_number = Column(String(50))  # Optional separate receipt number
    receipt_generated_at = Column(DateTime(timezone=True))  # When receipt was generated
    
    # Insurance information
    show_insurance = Column(Boolean, default=False)
    insurance_company = Column(String(255))
    insurance_policy_number = Column(String(100))
    insurance_claim_number = Column(String(100))
    insurance_deductible = Column(DECIMAL(15, 2))

    notes = Column(Text)
    terms = Column(Text)
    payment_terms = Column(Text)

    # Sections data - stores section structure (title, order, showSubtotal,
    # lump-sum flag/amount) as JSON, mirroring Estimate.sections_data
    sections_data = Column(JSON)

    # Document-level lump sum mode: hides qty/unit/rate/amount for all items
    # and replaces the calculated grand total with a single user-entered amount
    is_lump_sum_document = Column(Boolean, default=False)
    lump_sum_document_amount = Column(DECIMAL(15, 2))

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    # Relationships
    company = relationship("Company", foreign_keys=[company_id], back_populates="invoices")
    client_ref = relationship("Client", foreign_keys=[client_id], lazy='select')
    claim_ref = relationship("Claim", foreign_keys=[claim_id], lazy='select')
    items = relationship("InvoiceItem", back_populates="invoice", cascade="all, delete-orphan")
    receipts = relationship("Receipt", back_populates="invoice", cascade="all, delete-orphan")
    revisions = relationship(
        "InvoiceRevision",
        back_populates="invoice",
        cascade="all, delete-orphan",
        order_by="InvoiceRevision.version",
    )


class InvoiceRevision(Base, BaseModel):
    """An earlier version of an invoice, frozen when the invoice was revised.

    pdf_data is what that version printed (the preview-pdf request body), so
    its PDF can be made again exactly as it was sent, whatever the invoice,
    its company or its client look like now.
    """
    __tablename__ = "invoice_revisions"
    __table_args__ = (
        UniqueConstraint("invoice_id", "version", name="uq_invoice_revisions_invoice_version"),
        {'extend_existing': True},
    )

    invoice_id = Column(
        UUIDType(), ForeignKey("invoices.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version = Column(Integer, nullable=False)
    # That version's own revised date (None for the original)
    revised_date = Column(Date, nullable=True)
    total_amount = Column(DECIMAL(15, 2))
    # Deferred: listing versions must not pull every frozen logo and photo
    pdf_data = deferred(Column(JSON, nullable=False))
    created_by_id = Column(UUIDType(), ForeignKey("staff.id", ondelete="SET NULL"), nullable=True)

    invoice = relationship("Invoice", back_populates="revisions")


class InvoiceItem(Base, BaseModel):
    __tablename__ = "invoice_items"

    invoice_id = Column(UUIDType(), ForeignKey("invoices.id"))  # String → UUIDType으로 수정
    name = Column(String(255), nullable=True)  # Optional - prefer using line_item.description via line_item_id
    description = Column(Text)
    quantity = Column(DECIMAL(10, 2), default=1)
    unit = Column(String(50))
    rate = Column(DECIMAL(15, 2), default=0)
    amount = Column(DECIMAL(15, 2), default=0)
    taxable = Column(Boolean, default=True)
    tax_rate = Column(DECIMAL(5, 2), default=0)
    tax_amount = Column(DECIMAL(15, 2), default=0)
    order_index = Column(Integer, default=0)

    # Section/Group fields for organizing items
    primary_group = Column(String(255))  # Section name
    secondary_group = Column(String(255))  # Sub-category (optional)
    sort_order = Column(Integer, default=0)  # Sort order within section

    # Line item integration - use this to reference cat/item codes
    line_item_id = Column(UUIDType(), nullable=True)  # References line_items.id - use for cat/item lookup
    is_custom_override = Column(Boolean, default=False)
    override_values = Column(Text)  # JSON string for override values

    # Rich text note field for item-specific notes
    note = Column(Text)  # HTML content for rich text notes

    # Images attached to this line item
    images = Column(JSON, default=list)  # [{id, title, url, order_index}]

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    # Relationships
    invoice = relationship("Invoice", back_populates="items")
    # Note: line_item relationship defined in line_items.models to avoid circular imports