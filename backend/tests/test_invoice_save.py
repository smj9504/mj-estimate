"""Saving an invoice: what used to fail or save the wrong total, and the
rebuild project's final invoice amount following its invoice. Runs the real
routes on a throwaway SQLite database (the fixture is test_document_duplicate's).

Postgres refuses text longer than its column and SQLite takes it, so the
lengths are checked against the columns here."""

from datetime import datetime
from pathlib import Path
import sys
import uuid

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_document_duplicate import INVOICES, ITEMS, env, new_invoice  # noqa: E402,F401
from app.domains.client.models import Claim, Client  # noqa: E402
from app.domains.invoice.models import InvoiceItem  # noqa: E402
from app.domains.rebuild.models import RebuildCompletionDoc, RebuildProject  # noqa: E402

NAME_MAX = InvoiceItem.name.type.length
LONG = 'Kitchen: ' + 'replace the cabinets and the countertop, ' * 10
PLAIN = dict(adjustments=[], tax_rate=0, payments=[])


def save(env, invoice, **changes):  # noqa: F811
    response = env.api.put(f"{INVOICES}/{invoice['id']}", json={**PLAIN, **changes})
    assert response.status_code == 200, response.text
    return env.api.get(f"{INVOICES}/{invoice['id']}").json()


def item(**changes):
    return {'name': 'Work', 'description': 'Work', 'quantity': 1, 'unit': 'LS', 'rate': 100,
            'taxable': False, 'primary_group': 'Kitchen', **changes}


# ---------------------------------------------------------------------------
# Long text
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('name, description', [
    (LONG, LONG),  # what the page sends for a line without a name
    (LONG, ''),
])
def test_a_long_line_is_saved_whole_with_a_name_that_fits(env, name, description):  # noqa: F811
    assert len(LONG) > NAME_MAX
    line = item(name=name, description=description)
    for saved in (
        new_invoice(env, items=[line]),
        save(env, new_invoice(env, invoice_number='INV-2'), items=[line]),
    ):
        [got] = saved['items']
        assert got['description'] == LONG
        assert len(got['name']) <= NAME_MAX
        assert got['name'].endswith('...')


def test_a_name_that_just_fits_is_left_alone(env):  # noqa: F811
    name = 'x' * NAME_MAX
    [got] = save(env, new_invoice(env), items=[item(name=name)])['items']
    assert got['name'] == name


@pytest.mark.parametrize('field', ['unit', 'primary_group', 'secondary_group'])
def test_other_text_too_long_is_refused_by_name(env, field):  # noqa: F811
    too_long = 'x' * (getattr(InvoiceItem, field).type.length + 1)
    invoice = new_invoice(env)
    response = env.api.put(f"{INVOICES}/{invoice['id']}", json={**PLAIN, 'items': [item(**{field: too_long})]})
    assert response.status_code == 422
    assert response.json()['detail'][0]['loc'] == ['body', 'items', 0, field]
    # One that fits is taken
    save(env, invoice, items=[item(**{field: too_long[1:]})])


# ---------------------------------------------------------------------------
# A total without any items
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('changes, total', [
    (dict(sections=[{'id': 'a', 'title': 'Work', 'isLumpSum': True, 'lumpSumAmount': 7000}]), 7000),
    (dict(sections=[], is_lump_sum_document=True, lump_sum_document_amount=9000), 9000),
    (dict(sections=[]), 0),
])
def test_the_total_is_worked_out_without_items_too(env, changes, total):  # noqa: F811
    saved = save(env, new_invoice(env), items=[], **{'payments': [{'amount': 20}], **changes})
    assert saved['items'] == []
    assert (saved['total'], saved['balance_due']) == (total, total - 20)


# ---------------------------------------------------------------------------
# The rebuild project's final invoice amount
# ---------------------------------------------------------------------------

@pytest.fixture
def project(env):  # noqa: F811
    with env.database.get_session() as s:
        client = Client(display_name='Pat Example', owners=[])
        s.add(client)
        s.flush()
        claim = Claim(client_id=client.id, claim_number='C-1')
        s.add(claim)
        s.flush()
        row = RebuildProject(claim_id=claim.id, title='Rebuild', status='completed', final_invoice_amount=1234)
        s.add(row)
        s.commit()
        return str(row.id)


def add_doc(env, project, invoice, day):  # noqa: F811
    with env.database.get_session() as s:
        s.add(RebuildCompletionDoc(
            project_id=uuid.UUID(project), doc_type='invoice', title='Invoice', status='final',
            invoice_id=uuid.UUID(invoice['id']) if invoice else None, created_at=datetime(2026, 11, day)))
        s.commit()


def final_amount(env, project):  # noqa: F811
    with env.database.get_session() as s:
        row = s.query(RebuildProject).filter(RebuildProject.id == project).one()
        return float(row.final_invoice_amount)


def test_the_final_amount_follows_the_invoice(env, project):  # noqa: F811
    invoice = new_invoice(env)
    add_doc(env, project, invoice, 1)
    save(env, invoice, items=[item(rate=6543.21)])
    assert final_amount(env, project) == 6543.21
    # A lump sum too, which has no items to add up
    save(env, invoice, items=[], sections=[], is_lump_sum_document=True, lump_sum_document_amount=9000)
    assert final_amount(env, project) == 9000


def test_it_is_the_total_not_the_balance(env, project):  # noqa: F811
    invoice = new_invoice(env)
    add_doc(env, project, invoice, 1)
    saved = save(env, invoice, items=[item(rate=500)], payments=[{'amount': 200}])
    assert saved['balance_due'] == 300
    assert final_amount(env, project) == 500


def test_only_the_newest_invoice_is_the_final_one(env, project):  # noqa: F811
    old, new = new_invoice(env), new_invoice(env, invoice_number='INV-2')
    add_doc(env, project, new, 2)  # added first, but the newer one
    add_doc(env, project, old, 1)
    add_doc(env, project, None, 3)  # an uploaded one isn't linked to any amount

    save(env, old, items=[item(rate=111)])
    assert final_amount(env, project) == 1234
    save(env, new, items=[item(rate=222)])
    assert final_amount(env, project) == 222


def test_once_the_newest_is_deleted_the_one_before_it_is_the_final_one(env, project):  # noqa: F811
    old, new = new_invoice(env), new_invoice(env, invoice_number='INV-2')
    add_doc(env, project, old, 1)
    add_doc(env, project, new, 2)
    assert env.api.delete(f"{INVOICES}/{new['id']}").status_code == 200
    save(env, old, items=[item(rate=111)])
    assert final_amount(env, project) == 111


def test_a_save_that_leaves_the_total_alone_keeps_an_amount_typed_in(env, project):  # noqa: F811
    """Generating a receipt saves the payments and nothing else"""
    invoice = new_invoice(env)
    add_doc(env, project, invoice, 1)
    response = env.api.put(f"{INVOICES}/{invoice['id']}", json={'payments': [{'amount': 20}]})
    assert response.status_code == 200
    assert final_amount(env, project) == 1234


def test_another_invoice_leaves_the_project_alone(env, project):  # noqa: F811
    add_doc(env, project, new_invoice(env), 1)
    save(env, new_invoice(env, invoice_number='INV-2'), items=ITEMS)
    assert final_amount(env, project) == 1234


def test_the_invoice_is_saved_even_if_the_project_cannot_be(env, project, monkeypatch):  # noqa: F811
    from app.domains.rebuild import estimate_invoice

    def broken(*args):
        raise RuntimeError('database trouble')
    monkeypatch.setattr(estimate_invoice, 'sync_final_invoice_amount', broken)
    invoice = new_invoice(env)
    add_doc(env, project, invoice, 1)
    assert save(env, invoice, items=[item(rate=500)])['total'] == 500


# ---------------------------------------------------------------------------
# Filing an invoice under a claim
# ---------------------------------------------------------------------------

def a_claim(env):  # noqa: F811
    with env.database.get_session() as s:
        client = Client(display_name='Pat Example', owners=[])
        s.add(client)
        s.flush()
        claim = Claim(client_id=client.id, claim_number='C-2')
        s.add(claim)
        s.commit()
        return str(claim.id)


def test_an_invoice_is_filed_under_its_claim_when_made(env):  # noqa: F811
    claim = a_claim(env)
    invoice = new_invoice(env, claim_id=claim)
    assert invoice['claim_id'] == claim
    assert env.api.get(f"{INVOICES}/{invoice['id']}").json()['claim_id'] == claim


def test_an_invoice_is_filed_under_a_claim_later(env):  # noqa: F811
    claim = a_claim(env)
    invoice = new_invoice(env)
    assert invoice.get('claim_id') is None
    saved = save(env, invoice, status='pending', claim_id=claim)
    assert (saved['claim_id'], saved['status']) == (claim, 'pending')
    # A save that leaves it out keeps it
    assert save(env, invoice, status='paid')['claim_id'] == claim


def test_a_claim_they_cannot_see_is_refused(env):  # noqa: F811
    from types import SimpleNamespace
    from app.domains.auth.dependencies import get_current_staff
    from app.domains.staff.models import StaffRole
    from test_document_duplicate import ME, app

    claim = a_claim(env)
    invoice = new_invoice(env)
    app.dependency_overrides[get_current_staff] = lambda: SimpleNamespace(
        id=ME, role=StaffRole.technician, username='tech')
    response = env.api.put(f"{INVOICES}/{invoice['id']}", json={**PLAIN, 'claim_id': claim})
    assert response.status_code == 404, response.text
    response = env.api.post(f"{INVOICES}/", json={
        'invoice_number': 'INV-9', 'client': {'name': 'Pat'}, 'items': [], 'claim_id': claim})
    assert response.status_code == 404, response.text
