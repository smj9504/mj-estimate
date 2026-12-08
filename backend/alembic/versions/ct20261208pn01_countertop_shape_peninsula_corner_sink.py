"""kitchen countertop cut to angled walls, peninsula back panel, sink in a blind corner

cabinet_estimates.countertop_angled_corners,
cabinet_estimates.island_countertop_angled_corners: places the perimeter / island
top turns at an angle other than 90 degrees (the Sketch counts them). A top with
any is priced on 20% more slab and the PDF says why.

cabinet_estimates.peninsula_back_panel_sqft: the finished panel on the open back
of perimeter bases with no wall behind them (a peninsula).

cabinet_boxes.has_sink: a blind corner base with the sink set in its open part.

Revision ID: ct20261208pn01
Revises: dp20261130iv01
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa

revision = "ct20261208pn01"
down_revision = "dp20261130iv01"
branch_labels = None
depends_on = None

COLUMNS = [
    ("cabinet_estimates", sa.Column("countertop_angled_corners", sa.Integer(), nullable=True, server_default="0")),
    ("cabinet_estimates", sa.Column("island_countertop_angled_corners", sa.Integer(), nullable=True, server_default="0")),
    ("cabinet_estimates", sa.Column("peninsula_back_panel_sqft", sa.Float(), nullable=True, server_default="0")),
    ("cabinet_boxes", sa.Column("has_sink", sa.Boolean(), nullable=True, server_default=sa.false())),
]


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, column in COLUMNS:
        if column.name not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, column)


def downgrade() -> None:
    for table, column in reversed(COLUMNS):
        op.drop_column(table, column.name)
