"""
A staff member's key for sending PDFs from their phone's share sheet.

The iPhone shortcut can't sign in, so it sends this key instead. All the key
can do is add a PDF to its owner's own review list; it can't read anything or
file anything on a claim. Only its SHA-256 is kept.
"""

from sqlalchemy import Column, DateTime, ForeignKey, String

from app.core.base_models import BaseModel
from app.core.database_factory import Base
from app.core.database_types import UUIDType


class PhoneShareKey(Base, BaseModel):
    __tablename__ = "phone_share_keys"
    __table_args__ = {"extend_existing": True}

    # One each: making a new key replaces the old one
    staff_id = Column(
        UUIDType(), ForeignKey("staff.id", ondelete="CASCADE"), nullable=False, unique=True,
    )
    key_hash = Column(String(64), nullable=False, unique=True)
    # The address the app was open at when the key was made; the shortcut
    # opens the shared PDF there
    app_url = Column(String(255), nullable=False)
    last_used_at = Column(DateTime(timezone=True), nullable=True)
