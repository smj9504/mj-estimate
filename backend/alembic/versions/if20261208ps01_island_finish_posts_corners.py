"""kitchen island finish: decorative back and ends, posts, clipped / rounded top corners

cabinet_estimates.island_panel_style: what the island's back and ends are
finished in - flat (the plain finished panel, as before), shaker (frames
applied to it) or beadboard. Existing estimates stay flat.

cabinet_estimates.island_posts, island_post_count: decorative posts
(pilasters) at the island's outside corners (corners), or there and between
the back panels (corners_between), and how many; the Sketch counts them.

cabinet_estimates.island_countertop_clipped_corners,
island_countertop_rounded_corners: island top corners cut at 45 degrees or
rounded, each a fabrication fee; a clipped one also cuts the island under it.

Revision ID: if20261208ps01
Revises: hw20261208bs01
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa

revision = "if20261208ps01"
down_revision = "hw20261208bs01"
branch_labels = None
depends_on = None

COLUMNS = [
    ("cabinet_estimates", sa.Column("island_panel_style", sa.String(20), nullable=True, server_default="flat")),
    ("cabinet_estimates", sa.Column("island_posts", sa.String(20), nullable=True, server_default="none")),
    ("cabinet_estimates", sa.Column("island_post_count", sa.Integer(), nullable=True, server_default="0")),
    ("cabinet_estimates", sa.Column("island_countertop_clipped_corners", sa.Integer(), nullable=True, server_default="0")),
    ("cabinet_estimates", sa.Column("island_countertop_rounded_corners", sa.Integer(), nullable=True, server_default="0")),
]


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, column in COLUMNS:
        if column.name not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, column)


def downgrade() -> None:
    for table, column in reversed(COLUMNS):
        op.drop_column(table, column.name)
