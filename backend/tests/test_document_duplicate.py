"""Duplicating an invoice or estimate makes a new draft with the same content:
its own number in the company's sequence, today's dates, and none of the
original's payments, receipts or revisions. Runs the real routes on a
throwaway SQLite database."""

from datetime import date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
import sys
import uuid
from zoneinfo import ZoneInfo

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from sqlalchemy.dialects.postgresql import ARRAY, INET, JSONB, UUID as PG_UUID
from sqlalchemy.dialects.sqlite import base as sqlite_base
from sqlalchemy.ext.compiler import compiles

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.common.utils.document_copy import dates_from_today  # noqa: E402
from app.core import database_factory  # noqa: E402
from app.core.database_factory import Base, SQLiteDatabase  # noqa: E402
from app.domains.auth.dependencies import get_current_staff  # noqa: E402
from app.domains.company.models import Company  # noqa: E402
from app.domains.estimate.service import EstimateService  # noqa: E402
from app.domains.invoice.models import Invoice  # noqa: E402
from app.domains.invoice.service import InvoiceService  # noqa: E402
from app.domains.staff.models import StaffRole  # noqa: E402
from app.main import app  # noqa: E402

ESTIMATES = '/api/estimates'
INVOICES = '/api/invoices'
COMPANY_ID = '11111111-1111-1111-1111-111111111111'
ME = '00000000-0000-0000-0000-0000000000ad'
YEAR = datetime.utcnow().year


@compiles(JSONB, 'sqlite')
def _jsonb(type_, compiler, **kw):
    return 'JSON'


@compiles(ARRAY, 'sqlite')
def _array(type_, compiler, **kw):
    return 'JSON'


@compiles(INET, 'sqlite')
def _inet(type_, compiler, **kw):
    return 'VARCHAR(45)'


@compiles(PG_UUID, 'sqlite')
def _uuid(type_, compiler, **kw):
    return 'VARCHAR(36)'


@pytest.fixture
def env(tmp_path, monkeypatch):
    # The repository writes dates as ISO strings, which Postgres takes and
    # SQLite's DateTime refuses; parse them as Postgres would
    real = sqlite_base.DATETIME.bind_processor

    def bind_processor(self, dialect):
        process = real(self, dialect)

        def parse_then_process(value):
            if isinstance(value, str):
                value = datetime.fromisoformat(value.replace('Z', '+00:00'))
            return process(value)
        return parse_then_process
    monkeypatch.setattr(sqlite_base.DATETIME, 'bind_processor', bind_processor)

    database = SQLiteDatabase(f"sqlite:///{tmp_path / 'test.db'}")
    sa.event.listen(
        database.engine, 'connect', lambda conn, _: conn.execute('PRAGMA foreign_keys=OFF')
    )
    for table in Base.metadata.sorted_tables:
        try:
            table.create(database.engine, checkfirst=True)
        except Exception:
            pass
    monkeypatch.setattr(database_factory, 'get_database', lambda: database)
    with database.get_session() as s:
        s.add(Company(id=uuid.UUID(COMPANY_ID), name='Acme Restoration', company_code='AC1M',
                      address='1 Main St', city='Springfield', state='VA'))
        s.commit()

    app.dependency_overrides[get_current_staff] = lambda: SimpleNamespace(
        id=ME, role=StaffRole.admin, username='admin')

    def get_db():
        session = database.get_session()
        try:
            yield session
            session.commit()
        finally:
            session.close()
    app.dependency_overrides[database_factory.get_db_session] = get_db

    yield SimpleNamespace(api=TestClient(app, raise_server_exceptions=True), database=database)
    app.dependency_overrides.pop(get_current_staff, None)
    app.dependency_overrides.pop(database_factory.get_db_session, None)


def today():
    return datetime.now(ZoneInfo('America/New_York')).date()


def day(value):
    return datetime.fromisoformat(value).date()


def same_but(original, copy, *changed):
    """Everything but the identity and the named fields is the same"""
    changed = {'id', 'created_at', 'updated_at', 'items', *changed}
    assert {k: v for k, v in copy.items() if k not in changed} == \
           {k: v for k, v in original.items() if k not in changed}

    def content(items):
        own = {'id', 'invoice_id', 'estimate_id', 'created_at', 'updated_at'}
        return [{k: v for k, v in item.items() if k not in own} for item in items]
    assert content(copy['items']) == content(original['items'])
    assert not {i['id'] for i in copy['items']} & {i['id'] for i in original['items']}


ITEMS = [
    {'name': 'DRY', 'description': 'Drywall', 'quantity': 10, 'unit': 'SF', 'rate': 10,
     'primary_group': 'Kitchen', 'note': '<p>Match texture</p>', 'sort_order': 0},
    {'name': 'VAN', 'description': 'Vanity', 'quantity': 1, 'unit': 'EA', 'rate': 50,
     'taxable': False, 'primary_group': 'Bath', 'sort_order': 1},
]


def new_invoice(env, **changes):
    body = {
        'invoice_number': f'INV-AC1M-{YEAR}-7',
        'company_id': COMPANY_ID,
        'client': {'name': 'Jane Homeowner', 'address': '2 Oak St', 'zipcode': '22150'},
        'date': '2026-01-05',
        'due_date': '2026-01-20',
        'status': 'paid',
        'show_insurance': True,
        'insurance': {'company': 'Example Mutual', 'claim_number': 'C-1'},
        'adjustments': [{'name': 'Holiday', 'percentage': 10, 'type': 'add', 'order': 1}],
        'tax_rate': 6,
        'payments': [{'amount': 20, 'date': '2026-01-10'}],
        'payment_terms': 'Net 15',
        'notes': 'Thanks',
        'sections': [
            {'id': 's1', 'title': 'Kitchen', 'showSubtotal': True, 'isLumpSum': False, 'items': [], 'subtotal': 0},
            {'id': 's2', 'title': 'Bath', 'showSubtotal': True, 'isLumpSum': False, 'items': [], 'subtotal': 0},
        ],
        'items': ITEMS,
        **changes,
    }
    created = env.api.post(f'{INVOICES}/', json=body)
    assert created.status_code == 200, created.text
    return env.api.get(f"{INVOICES}/{created.json()['id']}").json()


def new_estimate(env, **changes):
    body = {
        'estimate_number': f'EST-AC1M-{YEAR}-0001',
        'estimate_type': 'standard',
        'company_id': COMPANY_ID,
        'client_name': 'Jane Homeowner',
        'estimate_date': f'{YEAR}-01-05T00:00:00',
        'valid_until': f'{YEAR}-01-25T00:00:00',
        'loss_date': f'{YEAR}-01-01T00:00:00',
        'status': 'accepted',
        'insurance_company': 'Example Mutual',
        'adjuster_name': 'Pat Adjuster',
        'adjustments': [{'name': 'Holiday', 'percentage': 10, 'type': 'add', 'order': 1}],
        'tax_method': 'percentage',
        'tax_rate': 6,
        'room_data': {'rooms': ['Kitchen']},
        'payment_schedule': [
            {'label': 'Deposit', 'type': 'percentage', 'value': 30, 'due_label': 'Upon signing', 'sort_order': 0},
        ],
        'sections_data': [{'id': 's1', 'title': 'Kitchen', 'order': 0, 'showSubtotal': True,
                           'is_lump_sum': False, 'taxable': True}],
        'items': ITEMS,
        **changes,
    }
    created = env.api.post(f'{ESTIMATES}/', json=body)
    assert created.status_code == 200, created.text
    return env.api.get(f"{ESTIMATES}/{created.json()['id']}").json()


def duplicate(env, base, document_id):
    response = env.api.post(f'{base}/{document_id}/duplicate')
    assert response.status_code == 200, response.text
    copy = env.api.get(f"{base}/{response.json()['id']}").json()
    assert response.json() == copy  # the answer is the copy, in full
    return copy


def test_an_invoice_copy_is_a_fresh_draft_with_the_same_content(env):
    original = new_invoice(env)
    assert original['payments']

    copy = duplicate(env, INVOICES, original['id'])

    same_but(original, copy, 'invoice_number', 'date', 'invoice_date', 'due_date',
             'status', 'payments', 'paid_amount', 'balance_due')
    assert copy['invoice_number'] == f'INV-AC1M-{YEAR}-8'
    assert copy['status'] == 'draft'
    assert copy['payments'] == [] and copy['paid_amount'] == 0
    assert copy['balance_due'] == copy['total'] == original['total'] > 0
    # Dated today with the original's 15 days to pay, not already overdue
    assert day(copy['date']) == today()
    assert day(copy['due_date']) == today() + timedelta(days=15)
    # The original is untouched
    assert env.api.get(f"{INVOICES}/{original['id']}").json() == original


def test_an_invoice_item_without_a_description_can_be_copied(env):
    """This failed with "Item description is required" """
    original = new_invoice(env, items=[{'name': 'DRY', 'quantity': 1, 'rate': 10}], sections=None)
    same_but(original, duplicate(env, INVOICES, original['id']),
             'invoice_number', 'date', 'invoice_date', 'due_date',
             'status', 'payments', 'paid_amount', 'balance_due')


def test_a_lump_sum_invoice_keeps_its_amount(env):
    original = new_invoice(env, is_lump_sum_document=True, lump_sum_document_amount=999.5, payments=[])
    copy = duplicate(env, INVOICES, original['id'])
    assert copy['is_lump_sum_document'] is True
    assert copy['total'] == copy['balance_due'] == copy['lump_sum_document_amount'] == 999.5


def test_a_revised_invoice_copies_as_a_first_version(env):
    original = new_invoice(env)
    with env.database.get_session() as s:
        row = s.query(Invoice).filter(Invoice.id == original['id']).one()
        row.version = 3
        row.revised_date = today()
        row.has_receipt = True
        row.receipt_number = 'R-1'
        row.receipt_generated_at = datetime(2026, 1, 11)
        row.claim_id = uuid.UUID(int=5)
        row.client_id = uuid.UUID(int=6)

    copy_id = duplicate(env, INVOICES, original['id'])['id']

    with env.database.get_session() as s:
        copy = s.query(Invoice).filter(Invoice.id == copy_id).one()
        assert (copy.version, copy.revised_date, copy.revisions) == (1, None, [])
        assert (copy.has_receipt, copy.receipt_number, copy.receipt_generated_at) == (False, None, None)
        # Stays with the same client and claim
        assert (str(copy.claim_id), str(copy.client_id)) == (str(uuid.UUID(int=5)), str(uuid.UUID(int=6)))
        assert str(copy.owner_id) == ME


@pytest.mark.parametrize('estimate_type, prefix', [
    ('standard', f'EST-AC1M-{YEAR}'),
    ('insurance', f'EST-AC1M-INS-{YEAR}'),
])
def test_an_estimate_copy_is_a_fresh_draft_with_the_same_content(env, estimate_type, prefix):
    original = new_estimate(env, estimate_type=estimate_type, estimate_number=f'{prefix}-0001')

    copy = duplicate(env, ESTIMATES, original['id'])

    same_but(original, copy, 'estimate_number', 'estimate_date', 'valid_until', 'status')
    assert copy['estimate_number'] == f'{prefix}-0002'
    assert copy['status'] == 'draft'
    assert copy['total_amount'] == original['total_amount'] > 0
    assert day(copy['estimate_date']) == today()
    assert day(copy['valid_until']) == today() + timedelta(days=20)
    assert copy['loss_date'] == original['loss_date']
    assert env.api.get(f"{ESTIMATES}/{original['id']}").json() == original


def test_a_number_already_in_use_is_skipped(env):
    """Estimate numbers count what exists: with one deleted, the count
    lands on a number another estimate has"""
    first = new_estimate(env)
    new_estimate(env, estimate_number=f'EST-AC1M-{YEAR}-0002')
    kept = new_estimate(env, estimate_number=f'EST-AC1M-{YEAR}-0003')
    assert env.api.delete(f"{ESTIMATES}/{first['id']}").status_code == 200

    copies = [duplicate(env, ESTIMATES, kept['id']) for _ in range(2)]

    numbers = [copy['estimate_number'] for copy in copies]
    assert numbers[0] == f'EST-AC1M-{YEAR}-0004'
    assert len({kept['estimate_number'], *numbers}) == 3


def test_without_a_company_copies_still_get_their_own_numbers(env):
    original = new_invoice(env, company_id=None, invoice_number='MINE')
    numbers = [duplicate(env, INVOICES, original['id'])['invoice_number'] for _ in range(3)]
    assert len({'MINE', *numbers}) == 4


def test_a_colleagues_copy_keeps_the_dates(env):
    invoice, estimate = new_invoice(env), new_estimate(env)

    copy = InvoiceService(env.database).duplicate(invoice['id'], keep_dates=True)
    assert (day(copy['invoice_date']), day(copy['due_date'])) == (date(2026, 1, 5), date(2026, 1, 20))
    copy = EstimateService(env.database).duplicate(estimate['id'], keep_dates=True)
    assert (day(copy['estimate_date']), day(copy['valid_until'])) == (date(YEAR, 1, 5), date(YEAR, 1, 25))


@pytest.mark.parametrize('start, end, days', [
    (datetime(2026, 1, 5), datetime(2026, 1, 5), 0),    # due on receipt
    (datetime(2026, 1, 5), datetime(2026, 1, 1), 30),   # due before it was issued
    (datetime(2026, 1, 5), None, 30),
    (None, datetime(2026, 1, 5), 30),
])
def test_how_long_a_copy_runs(start, end, days):
    first, last = dates_from_today(start, end)
    assert (first.date(), (last - first).days) == (today(), days)


def test_a_document_that_does_not_exist(env):
    for base in (INVOICES, ESTIMATES):
        assert env.api.post(f'{base}/{uuid.uuid4()}/duplicate').status_code == 404
