"""kitchen backsplash: the wall behind the range hood tiled on up

cabinet_estimates.include_hood_wall_tile,
cabinet_estimates.hood_wall_tile_sqft: some kitchens tile the whole wall behind
the hood in the backsplash's tile, from its top up between the uppers either
side. Priced at the backsplash's rate per SF, on a line of its own; the Sketch
measures it.

Revision ID: hw20261208bs01
Revises: hs20261208dr01
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa

revision = "hw20261208bs01"
down_revision = "hs20261208dr01"
branch_labels = None
depends_on = None

COLUMNS = [
    ("cabinet_estimates", sa.Column("include_hood_wall_tile", sa.Boolean(), nullable=True, server_default=sa.false())),
    ("cabinet_estimates", sa.Column("hood_wall_tile_sqft", sa.Float(), nullable=True)),
]


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, column in COLUMNS:
        if column.name not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, column)


def downgrade() -> None:
    for table, column in reversed(COLUMNS):
        op.drop_column(table, column.name)
