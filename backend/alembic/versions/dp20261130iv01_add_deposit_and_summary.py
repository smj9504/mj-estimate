"""invoice deposit, and the summary on invoices and estimates

invoices.deposit: the deposit still to be paid, as {label, type, value,
due_label, balance_due_label}; null when the invoice doesn't ask for one.
Estimates keep theirs in payment_schedule, already there.

invoices.summary_blocks, estimates.summary_blocks: the summary printed below
the totals, a list of blocks; null or empty when there isn't one.

Neither changes a total.

Revision ID: dp20261130iv01
Revises: rb20261126ci01
Create Date: 2026-11-30
"""

from alembic import op
import sqlalchemy as sa

revision = "dp20261130iv01"
down_revision = "rb20261126ci01"
branch_labels = None
depends_on = None

COLUMNS = [("invoices", "deposit"), ("invoices", "summary_blocks"), ("estimates", "summary_blocks")]


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, name in COLUMNS:
        if name not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, sa.Column(name, sa.JSON(), nullable=True))


def downgrade() -> None:
    for table, name in reversed(COLUMNS):
        op.drop_column(table, name)
