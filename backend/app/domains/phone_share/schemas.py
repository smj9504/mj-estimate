"""Phone share request/response shapes"""

from datetime import datetime
from typing import Optional

from pydantic import BaseModel


class PhoneShareKeyStatus(BaseModel):
    has_key: bool
    created_at: Optional[datetime] = None
    last_used_at: Optional[datetime] = None


class PhoneShareKeyCreated(BaseModel):
    """The only time the key itself is sent"""
    key: str


class SharedPdf(BaseModel):
    """A PDF sent from a phone, with the claim it looks like it belongs to"""
    log_id: str
    file_name: str
    file_size: Optional[int] = None
    shared_at: Optional[datetime] = None
    # pending | uploaded | skipped, as in Attachment Review
    status: str
    is_insurance_estimate: Optional[bool] = None
    client_id: Optional[str] = None
    client_name: Optional[str] = None
    claim_id: Optional[str] = None
    claim_number: Optional[str] = None
    # claim_number | policy_number | address | manual | ...
    match_method: Optional[str] = None
    # What it was filed on the claim as, once filed
    document_type: Optional[str] = None
