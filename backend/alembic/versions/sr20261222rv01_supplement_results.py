"""supplement review results and the final approved amount

A supplement's bid items go out together but are answered one by one, a few
together or all in one figure, with or without a PDF. Each answer is a row of
supplement_results; supplement_requests keeps what the claim settled on.

Revision ID: sr20261222rv01
Revises: if20261208ps01
Create Date: 2026-12-22
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from app.core.database_types import UUIDType

revision = 'sr20261222rv01'
down_revision = 'if20261208ps01'
branch_labels = None
depends_on = None

FINAL_COLUMNS = (
    ('final_approved_amount', sa.DECIMAL(15, 2)),
    ('approved_finalized_at', sa.DateTime(timezone=True)),
)


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())

    existing = {c['name'] for c in inspector.get_columns('supplement_requests')}
    for name, type_ in FINAL_COLUMNS:
        if name not in existing:
            op.add_column('supplement_requests', sa.Column(name, type_, nullable=True))

    if 'supplement_results' in inspector.get_table_names():
        return
    op.create_table(
        'supplement_results',
        sa.Column('id', UUIDType(), primary_key=True),
        sa.Column('supplement_id', UUIDType(),
                  sa.ForeignKey('supplement_requests.id', ondelete='CASCADE'), nullable=False),
        sa.Column('result_date', sa.Date(), nullable=False),
        sa.Column('received_from', sa.String(255)),
        sa.Column('notes', sa.Text()),
        sa.Column('bundled_amount', sa.DECIMAL(15, 2)),
        sa.Column('lines', postgresql.JSONB(), nullable=False),
        sa.Column('negotiation_id', UUIDType(),
                  sa.ForeignKey('claim_negotiations.id', ondelete='SET NULL')),
        sa.Column('document_file_id', sa.String(255)),
        sa.Column('document_file_name', sa.String(500)),
        sa.Column('created_by_id', UUIDType(), sa.ForeignKey('staff.id')),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True)),
    )
    op.create_index('ix_supplement_results_supplement', 'supplement_results', ['supplement_id'])
    op.create_index('ix_supplement_results_id', 'supplement_results', ['id'])


def downgrade() -> None:
    op.drop_table('supplement_results')
    for name, _ in FINAL_COLUMNS:
        op.drop_column('supplement_requests', name)
