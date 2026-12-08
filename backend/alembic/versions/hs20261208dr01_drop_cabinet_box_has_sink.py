"""drop cabinet_boxes.has_sink: a blind corner sink base is a cabinet of its own

ct20261208pn01 added cabinet_boxes.has_sink, a tick for a sink set in a
blind corner base's open part. The same day it gave way to the Blind Corner
Sink Base (specialty blind_corner_sink, SBBC48-SBBC60). A ticked base can't
simply become one: blind corner bases go up to 45" wide and the sink ones
start at 48", so the kitchen's sizes would change. Each ticked base is
listed in this migration's output (its estimate, code and width), left a
plain blind corner base, to be changed to a Blind Corner Sink Base by hand.

Revision ID: hs20261208dr01
Revises: ct20261208pn01
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa

revision = "hs20261208dr01"
down_revision = "ct20261208pn01"
branch_labels = None
depends_on = None


def _has_column() -> bool:
    return "has_sink" in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("cabinet_boxes")}


def upgrade() -> None:
    if not _has_column():
        return
    ticked = op.get_bind().execute(
        sa.text("SELECT estimate_id, code, width_inches FROM cabinet_boxes WHERE has_sink")
    ).fetchall()
    for estimate_id, code, width in ticked:
        print(
            f"cabinet_boxes.has_sink dropped: estimate {estimate_id}, {code} ({width}\"W) had a sink ticked; "
            "change it to a Blind Corner Sink Base"
        )
    op.drop_column("cabinet_boxes", "has_sink")


def downgrade() -> None:
    if not _has_column():
        op.add_column(
            "cabinet_boxes",
            sa.Column("has_sink", sa.Boolean(), nullable=True, server_default=sa.false()),
        )
