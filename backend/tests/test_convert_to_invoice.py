"""An invoice made from an estimate comes to the estimate's total, and a new
invoice is saved with the total worked out for it.

Converting left out the adjustments, O&P and the tax method. Saving any new
invoice then replaced its total with a simpler sum, which had no O&P and taxed
items that aren't taxable. Runs the real routes on a throwaway SQLite database
(the fixture is test_document_duplicate's)."""

from pathlib import Path
import json
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_document_duplicate import (  # noqa: E402,F401
    ESTIMATES, INVOICES, env, new_invoice,
)
import test_document_duplicate  # noqa: E402
from test_deposit import IN_SCHEDULE, pdf_service  # noqa: E402
from app.common.utils.deposit import invoice_deposit  # noqa: E402
from app.domains.estimate.models import Estimate  # noqa: E402
from app.domains.invoice.pdf_data import invoice_pdf_data  # noqa: E402
from app.domains.invoice.service import InvoiceService  # noqa: E402

# The estimates' items: $100 taxable and $50 not (test_document_duplicate.ITEMS)
HOLIDAY = {'name': 'Holiday', 'percentage': 10, 'type': 'add', 'order': 1}
DISCOUNT = {'name': 'Discount', 'percentage': 20, 'type': 'subtract', 'order': 2}
KITCHEN = {'id': 's1', 'title': 'Kitchen', 'order': 0, 'taxable': True}
BATH = {'id': 's2', 'title': 'Bath', 'order': 1, 'taxable': True}

CASES = {
    'nothing added': (dict(adjustments=[], tax_rate=0), 150.00),
    'tax on the taxable item only': (dict(adjustments=[], tax_rate=6), 156.00),
    # 150 + 10% = 165; 6% of the taxable 110 = 6.60
    'an adjustment and tax': (dict(adjustments=[HOLIDAY], tax_rate=6), 171.60),
    # 150 -> 165 -> 132; 6% of the taxable 88 = 5.28
    'adjustments in order, sent out of order': (dict(adjustments=[DISCOUNT, HOLIDAY], tax_rate=6), 137.28),
    # 150 + 20% = 180; 6% of the taxable 120 = 7.20
    'O&P and tax': (dict(adjustments=[], op_percent=20, tax_rate=6), 187.20),
    'O&P without tax': (dict(adjustments=[], op_percent=20, tax_rate=0), 180.00),
    # O&P isn't added on top of adjustments
    'adjustments and O&P': (dict(adjustments=[HOLIDAY], op_percent=20, tax_rate=0), 165.00),
    'a set tax amount': (
        dict(adjustments=[HOLIDAY], tax_method='specific', tax_rate=0, tax_amount=12.34), 177.34),
    # Kitchen is $500 whatever its items say: 550 + 10% = 605; 6% of 550 = 33
    'a lump-sum section': (
        dict(adjustments=[HOLIDAY], tax_rate=6,
             sections_data=[{**KITCHEN, 'is_lump_sum': True, 'lump_sum_amount': 500}, BATH]), 638.00),
    # Not taxed itself, and Bath's one item isn't either: 550 + 10% = 605
    'a lump-sum section that is not taxable': (
        dict(adjustments=[HOLIDAY], tax_rate=6, sections_data=[
            {**KITCHEN, 'is_lump_sum': True, 'lump_sum_amount': 500, 'taxable': False}, BATH]), 605.00),
    # Taxed on its $200, though its item isn't: 300 + 6%
    'a taxable lump-sum section of a non-taxable item': (
        dict(adjustments=[], tax_rate=6, sections_data=[
            KITCHEN, {**BATH, 'is_lump_sum': True, 'lump_sum_amount': 200}]), 318.00),
    'a lump-sum document': (
        dict(adjustments=[HOLIDAY], op_percent=20, tax_rate=6,
             is_lump_sum_document=True, lump_sum_document_amount=999.50), 999.50),
}


def new_estimate(env, **changes):  # noqa: F811
    return test_document_duplicate.new_estimate(env, **{'sections_data': [KITCHEN, BATH], **changes})


def convert(env, estimate):  # noqa: F811
    response = env.api.post(f"{ESTIMATES}/{estimate['id']}/convert-to-invoice")
    assert response.status_code == 200, response.text
    return env.api.get(f"{INVOICES}/{response.json()['invoice_id']}").json()


def printed_total(env, invoice_id):  # noqa: F811
    saved = InvoiceService(env.database).get_with_items(invoice_id)
    return pdf_service()._prepare_invoice_context(invoice_pdf_data(saved))['total']


@pytest.mark.parametrize('case', CASES)
def test_the_invoice_comes_to_the_estimates_total(env, case):  # noqa: F811
    money, expected = CASES[case]
    estimate = new_estimate(env, **money)
    assert estimate['total_amount'] == pytest.approx(expected, abs=0.005)

    invoice = convert(env, estimate)

    assert invoice['total'] == pytest.approx(expected, abs=0.005)
    assert invoice['balance_due'] == pytest.approx(expected, abs=0.005)
    assert invoice['tax_amount'] == pytest.approx(estimate['tax_amount'], abs=0.005)
    # The PDF adds it up for itself
    assert printed_total(env, invoice['id']) == pytest.approx(expected, abs=0.005)


def test_the_settings_behind_the_total_come_too(env):  # noqa: F811
    """The invoice page adds it up again from these, and saves what it gets"""
    invoice = convert(env, new_estimate(env, adjustments=[DISCOUNT, HOLIDAY], tax_rate=6))
    assert [(a['name'], a['percentage'], a['type']) for a in invoice['adjustments']] == [
        ('Holiday', 10, 'add'), ('Discount', 20, 'subtract')]
    assert (invoice['tax_method'], invoice['tax_rate']) == ('percentage', 6)

    invoice = convert(env, new_estimate(
        env, estimate_number='EST-2', adjustments=[], op_percent=20,
        tax_method='specific', tax_rate=0, tax_amount=12.34))
    assert (invoice['op_percent'], invoice['tax_method'], invoice['tax_amount']) == (20, 'specific', 12.34)


@pytest.mark.parametrize('case', ['an adjustment and tax', 'O&P and tax', 'a set tax amount'])
def test_saving_it_again_keeps_the_total(env, case):  # noqa: F811
    money, expected = CASES[case]
    invoice = convert(env, new_estimate(env, **money))
    again = env.api.put(f"{INVOICES}/{invoice['id']}", json={
        key: invoice[key] for key in (
            'items', 'sections', 'adjustments', 'op_percent', 'tax_method', 'tax_rate', 'tax_amount', 'payments')
    })
    assert again.status_code == 200, again.text
    assert again.json()['total'] == pytest.approx(expected, abs=0.005)


def test_a_percentage_deposit_is_of_the_estimates_total(env):  # noqa: F811
    money, total = CASES['an adjustment and tax']
    invoice = convert(env, new_estimate(env, payment_schedule=[IN_SCHEDULE], **money))
    due = invoice_deposit(invoice['deposit'], invoice['total'], invoice['payments'])
    assert (due['amount'], due['remaining']) == (51.48, 120.12)  # 30% of 171.60
    assert due['amount'] + due['remaining'] == pytest.approx(total)


@pytest.mark.parametrize('stored, expected', [
    (json.dumps([{'percentage': 10, 'type': 'add'}]), 165.00),  # a JSON string, and no name
    (None, 150.00),
    ('not json', 150.00),
])
def test_adjustments_as_old_estimates_hold_them(env, stored, expected):  # noqa: F811
    estimate = new_estimate(env, adjustments=[], tax_rate=0)
    with env.database.get_session() as s:
        s.query(Estimate).filter(Estimate.id == estimate['id']).one().adjustments = stored
    assert convert(env, estimate)['total'] == pytest.approx(expected)


def test_an_item_with_only_a_name_can_be_converted(env):  # noqa: F811
    """Updating an estimate saves one; an invoice item needs a description"""
    estimate = new_estimate(env, adjustments=[], tax_rate=0)
    updated = env.api.put(f"{ESTIMATES}/{estimate['id']}", json={
        'items': [{'name': 'Vanity', 'description': '', 'quantity': 1, 'unit': 'EA', 'rate': 50}]})
    assert updated.status_code == 200, updated.text
    invoice = convert(env, estimate)
    assert [(i['name'], i['description']) for i in invoice['items']] == [('Vanity', 'Vanity')]
    assert invoice['total'] == 50


# A new invoice, as the invoice page makes it

@pytest.mark.parametrize('money, expected', [
    (dict(adjustments=[], tax_rate=6), 156.00),
    (dict(adjustments=[], op_percent=20, tax_rate=6), 187.20),
    (dict(adjustments=[], op_percent=20, discount=30, tax_rate=0), 150.00),
    (dict(adjustments=[HOLIDAY], tax_rate=6), 171.60),
    (dict(adjustments=[{'name': 'Deduction', 'fixed_amount': 50, 'type': 'subtract', 'order': 1}], tax_rate=0), 100.00),
    (dict(adjustments=[], tax_method='specific', tax_rate=0, tax_amount=12.34), 162.34),
])
def test_a_new_invoice_is_saved_with_its_own_total(env, money, expected):  # noqa: F811
    invoice = new_invoice(env, **money)  # with $20 already paid
    assert invoice['total'] == pytest.approx(expected, abs=0.005)
    assert invoice['balance_due'] == pytest.approx(expected - 20, abs=0.005)
    assert printed_total(env, invoice['id']) == pytest.approx(expected, abs=0.005)
