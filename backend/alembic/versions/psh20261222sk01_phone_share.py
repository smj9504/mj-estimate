"""phone share: PDFs sent from a phone's share sheet

- phone_share_keys: one key per staff member for their iPhone shortcut
  (only its hash).
- email_ingestion_logs: a shared PDF waits in Attachment Review like an
  emailed one, with no email account but the person who shared it.

Revision ID: psh20261222sk01
Revises: sr20261222rv01
"""
from alembic import op
import sqlalchemy as sa

revision = "psh20261222sk01"
down_revision = "sr20261222rv01"
branch_labels = None
depends_on = None

_KEYS = "phone_share_keys"
_LOGS = "email_ingestion_logs"
_COLUMN = "shared_by_staff_id"


def _has_column(conn, table: str, col: str) -> bool:
    return col in {c["name"] for c in sa.inspect(conn).get_columns(table)}


def upgrade() -> None:
    conn = op.get_bind()
    if not sa.inspect(conn).has_table(_KEYS):
        op.create_table(
            _KEYS,
            sa.Column("id", sa.UUID(), primary_key=True),
            sa.Column(
                "staff_id", sa.UUID(), sa.ForeignKey("staff.id", ondelete="CASCADE"),
                nullable=False, unique=True,
            ),
            sa.Column("key_hash", sa.String(64), nullable=False, unique=True),
            sa.Column("app_url", sa.String(255), nullable=False),
            sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "created_at", sa.DateTime(timezone=True),
                server_default=sa.func.now(), nullable=False,
            ),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_phone_share_keys_id", _KEYS, ["id"])

    if not sa.inspect(conn).has_table(_LOGS):
        return
    if not _has_column(conn, _LOGS, _COLUMN):
        op.add_column(_LOGS, sa.Column(
            _COLUMN, sa.UUID(), sa.ForeignKey("staff.id", ondelete="SET NULL"),
            nullable=True,
            comment="Who shared it from their phone; null for an emailed attachment",
        ))
    op.alter_column(_LOGS, "email_account_id", existing_type=sa.UUID(), nullable=True)


def downgrade() -> None:
    conn = op.get_bind()
    if sa.inspect(conn).has_table(_LOGS) and _has_column(conn, _LOGS, _COLUMN):
        # The older schema has nowhere to keep these; their files stay stored
        op.execute(sa.text(f"DELETE FROM {_LOGS} WHERE email_account_id IS NULL"))
        op.alter_column(_LOGS, "email_account_id", existing_type=sa.UUID(), nullable=False)
        op.drop_column(_LOGS, _COLUMN)
    if sa.inspect(conn).has_table(_KEYS):
        op.drop_table(_KEYS)
