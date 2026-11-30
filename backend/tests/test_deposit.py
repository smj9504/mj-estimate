"""A deposit still to be paid, on an invoice or estimate: shown only when it's
turned on, never part of the total, gone once the payments cover it. Saving
goes through the real routes on a throwaway SQLite database (the fixture is
test_document_duplicate's); printing renders the real templates."""

from datetime import date
from pathlib import Path
import re
import sys

import pytest
from jinja2 import Environment, FileSystemLoader

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_document_duplicate import (  # noqa: E402,F401
    ESTIMATES, INVOICES, duplicate, env, new_estimate, new_invoice,
)
from app.common.services.pdf_service import TEMPLATE_DIR, PDFService  # noqa: E402
from app.common.utils.deposit import (  # noqa: E402
    balance_due_label, deposit_amount, deposit_from_schedule, due_in_sentence,
    invoice_deposit, schedule_deposit,
)
from app.domains.estimate.service import EstimateService  # noqa: E402
from app.domains.invoice.pdf_data import invoice_pdf_data  # noqa: E402
from app.domains.invoice.service import InvoiceService  # noqa: E402

DEPOSIT = {'label': 'Deposit', 'type': 'percentage', 'value': 30, 'due_label': 'Upon signing', 'balance_due_label': 'Upon completion'}
IN_SCHEDULE = {**DEPOSIT, 'sort_order': 0, 'is_deposit': True}
VARIANTS = ['a', 'b', 'c']


# Amounts and names

@pytest.mark.parametrize('deposit, total, expected', [
    (None, 10000, 0),
    ({'type': 'percentage', 'value': 30}, 10000, 3000),
    ({'type': 'percentage', 'value': 33.33}, 999.99, 333.30),
    ({'type': 'fixed', 'value': 2500.5}, 10000, 2500.5),
    ({'type': 'fixed', 'value': 12000}, 10000, 10000),  # never more than the total
    ({'type': 'fixed', 'value': 500}, -200, 0),
    ({'type': 'percentage', 'value': None}, 10000, 0),
])
def test_the_amount(deposit, total, expected):
    assert float(deposit_amount(deposit, total)) == expected


def test_payments_count_toward_the_deposit_first():
    unpaid = invoice_deposit(DEPOSIT, 10000, [])
    assert (unpaid['amount'], unpaid['percent'], unpaid['remaining']) == (3000, 30, 7000)

    part = invoice_deposit(DEPOSIT, 10000, [{'amount': 1000}])
    # $2,000 is no longer 30%; with the $1,000 paid it all still adds up
    assert (part['amount'], part['percent'], part['remaining']) == (2000, None, 7000)

    assert invoice_deposit(DEPOSIT, 10000, [{'amount': 1000}, {'amount': 2000}]) is None
    assert invoice_deposit(None, 10000, []) is None
    assert invoice_deposit({**DEPOSIT, 'value': 0}, 10000, []) is None


def test_the_remaining_balance_takes_off_the_other_scheduled_payments():
    start = {'label': 'Start', 'type': 'fixed', 'value': 4000}
    finish = {'label': 'Finish', 'type': 'percentage', 'value': 30}
    assert schedule_deposit([IN_SCHEDULE], 10000)['remaining'] == 7000
    assert schedule_deposit([IN_SCHEDULE, start], 10000)['remaining'] == 3000
    assert schedule_deposit([IN_SCHEDULE, start, finish], 10000)['remaining'] == 0
    assert schedule_deposit([IN_SCHEDULE, start, start], 10000)['remaining'] == 0  # over
    assert schedule_deposit([start, finish], 10000) is None
    assert schedule_deposit(None, 10000) is None


@pytest.mark.parametrize('typed, reads', [
    ('Upon signing', 'upon signing'),
    ('Due upon signing', 'upon signing'),
    ('12/05/2026', '12/05/2026'),
    ('December 5', 'December 5'),
    ('Now', 'now'),
    ('Before work starts', 'before work starts'),
    ('', ''),
    (None, ''),
])
def test_due_in_a_sentence(typed, reads):
    assert due_in_sentence(typed) == reads


def test_the_balance_label_needs_a_deposit():
    assert balance_due_label(DEPOSIT, 100) == 'Upon completion'
    assert balance_due_label({**DEPOSIT, 'value': 0}, 100) == ''
    assert balance_due_label(None, 100) == ''


# Saving

def test_an_invoice_saves_changes_and_drops_its_deposit(env):  # noqa: F811
    plain = new_invoice(env)
    assert plain['deposit'] is None
    invoice = new_invoice(env, deposit=DEPOSIT)
    assert invoice['deposit'] == DEPOSIT
    # It takes nothing off the total or the balance
    assert (invoice['total'], invoice['balance_due']) == (plain['total'], plain['balance_due'])

    url = f"{INVOICES}/{invoice['id']}"
    changed = {**DEPOSIT, 'type': 'fixed', 'value': 50, 'due_label': None}
    assert env.api.put(url, json={'deposit': changed}).json()['deposit'] == changed
    # Saving something else leaves it alone
    assert env.api.put(url, json={'notes': 'Hi'}).json()['deposit'] == changed
    assert env.api.put(url, json={'deposit': None}).json()['deposit'] is None
    assert env.api.get(url).json()['deposit'] is None


@pytest.mark.parametrize('bad', [{'value': -1}, {'value': 101}, {'type': 'other'}])
def test_a_deposit_that_makes_no_sense_is_refused(env, bad):  # noqa: F811
    invoice = new_invoice(env)
    response = env.api.put(f"{INVOICES}/{invoice['id']}", json={'deposit': {**DEPOSIT, **bad}})
    assert response.status_code == 422


def test_a_duplicate_asks_for_the_deposit_again(env):  # noqa: F811
    original = new_invoice(env, deposit=DEPOSIT, payments=[
        {'amount': 1000, 'date': '2026-01-10', 'label': 'Deposit Paid'},
    ])
    copy = duplicate(env, INVOICES, original['id'])
    assert copy['deposit'] == DEPOSIT
    assert invoice_deposit(copy['deposit'], copy['total'], copy['payments'])['percent'] == 30


def test_the_payment_keeps_its_label(env):  # noqa: F811
    payments = [{'amount': 20, 'date': '2026-01-10', 'label': 'Deposit Paid'}]
    assert new_invoice(env, deposit=DEPOSIT, payments=payments)['payments'][0]['label'] == 'Deposit Paid'


def test_an_estimate_keeps_its_deposit_and_turns_it_off(env):  # noqa: F811
    for estimate_type in ('standard', 'insurance'):
        estimate = new_estimate(env, estimate_type=estimate_type, payment_schedule=[IN_SCHEDULE])
        assert estimate['payment_schedule'] == [IN_SCHEDULE]
        url = f"{ESTIMATES}/{estimate['id']}"
        assert env.api.put(url, json={'payment_schedule': []}).status_code == 200
        assert env.api.get(url).json()['payment_schedule'] in ([], None)


@pytest.mark.parametrize('schedule, expected', [
    ([IN_SCHEDULE], DEPOSIT),
    # Typed in as a plain entry, as they all were before
    ([{'label': 'Deposit ', 'type': 'fixed', 'value': 500, 'due_label': 'At signing', 'sort_order': 0}],
     {'label': 'Deposit', 'type': 'fixed', 'value': 500, 'due_label': 'At signing', 'balance_due_label': None}),
    ([{'label': 'Upon start', 'type': 'fixed', 'value': 500, 'sort_order': 0}], None),
    ([], None),
])
def test_converting_an_estimate_brings_the_deposit(env, schedule, expected):  # noqa: F811
    assert deposit_from_schedule(schedule) == expected
    estimate = new_estimate(env, payment_schedule=schedule)
    invoice = EstimateService(env.database).convert_to_invoice(estimate['id'])
    assert invoice['deposit'] == expected


# Printing

def pdf_service():
    """The real templates and filters, without WeasyPrint (not on every PC)"""
    service = PDFService.__new__(PDFService)
    service.template_dir = TEMPLATE_DIR
    service.env = Environment(loader=FileSystemLoader(str(TEMPLATE_DIR)))
    service._register_filters()
    return service


def text(html):
    html = re.sub(r'<(style|title)\b.*?</\1>', '', html, flags=re.S)
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', html)).strip()


def invoice_data(**changes):
    return {
        'invoice_number': 'INV-1', 'date': '2026-11-30', 'due_date': '2026-12-30',
        'company': {'name': 'Acme Restoration'}, 'client': {'name': 'Jane Homeowner'},
        'items': [{'name': 'Work', 'quantity': 1, 'unit': 'EA', 'rate': 10000, 'taxable': False}],
        'sections': [], 'payments': [], 'balance_due': 10000, **changes,
    }


def printed_invoice(variant, **changes):
    return text(pdf_service().generate_invoice_html(invoice_data(**changes), template_variant=variant))


@pytest.mark.parametrize('variant', VARIANTS)
def test_an_invoice_asks_for_the_deposit_first(variant):
    page = printed_invoice(variant, deposit=DEPOSIT)
    assert ('$3,000.00 USD deposit due upon signing' in page
            or 'Deposit Due upon signing $3,000.00' in page)
    assert 'Total $10,000.00' in page
    assert 'Deposit Due (30%) $3,000.00 Upon signing' in page
    assert 'Remaining Balance $7,000.00 Upon completion' in page
    # One amount to pay now, and one date for the rest
    assert 'Amount Due' not in page and 'Balance Due' not in page
    assert 'December 30' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_the_remaining_balance_uses_the_due_date_by_default(variant):
    terms = {**DEPOSIT, 'balance_due_label': ''}
    assert 'Remaining Balance $7,000.00 December 30, 2026' in printed_invoice(variant, deposit=terms)
    revised = printed_invoice(variant, deposit=terms, revised_date=date(2026, 12, 1))
    assert 'Remaining Balance $7,000.00 Upon receipt' in revised


@pytest.mark.parametrize('variant', VARIANTS)
def test_part_of_the_deposit_paid(variant):
    page = printed_invoice(variant, deposit=DEPOSIT, balance_due=9000,
                           payments=[{'amount': 1000, 'date': '2026-12-01', 'label': 'Deposit Paid'}])
    assert 'Deposit Paid (December 01, 2026) -$1,000.00' in page
    assert 'Deposit Due $2,000.00 Upon signing' in page and '(30%)' not in page
    assert 'Remaining Balance $7,000.00' in page
    assert 'Balance Due' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_once_the_deposit_is_paid_the_rest_is_due(variant):
    page = printed_invoice(variant, deposit=DEPOSIT, balance_due=7000,
                           payments=[{'amount': 3000, 'date': '2026-12-05', 'label': 'Deposit Paid'}])
    assert 'Deposit Paid (December 05, 2026) -$3,000.00' in page
    assert 'Balance Due $7,000.00' in page
    assert ('$7,000.00 USD due upon completion' in page
            or 'Balance Due upon completion $7,000.00' in page)
    assert 'Deposit Due' not in page and 'Remaining Balance' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_a_paid_invoice_asks_for_nothing(variant):
    page = printed_invoice(variant, deposit=DEPOSIT, balance_due=0, payments=[{'amount': 10000}])
    assert 'PAID IN FULL' in page and 'Deposit Due' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_the_whole_total_as_the_deposit_leaves_no_balance_line(variant):
    page = printed_invoice(variant, deposit={**DEPOSIT, 'value': 100})
    assert 'Deposit Due (100%) $10,000.00' in page and 'Remaining Balance' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_without_a_deposit_nothing_changes(variant):
    page = printed_invoice(variant)
    assert page == printed_invoice(variant, deposit=None)
    assert page == printed_invoice(variant, deposit={**DEPOSIT, 'value': 0})
    assert 'Amount Due $10,000.00' in page and 'December 30, 2026' in page
    assert 'Deposit' not in page and 'Remaining' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_typed_text_is_not_markup(variant):
    terms = {**DEPOSIT, 'due_label': 'Upon <b>signing</b>', 'balance_due_label': '<i>Later</i>'}
    html = pdf_service().generate_invoice_html(invoice_data(deposit=terms), template_variant=variant)
    assert '<b>signing' not in html and '<i>Later' not in html


def test_a_saved_invoice_prints_its_deposit(env):  # noqa: F811
    """The PDF made from the saved invoice (download, email, frozen versions)"""
    invoice = new_invoice(env, deposit=DEPOSIT, payments=[])
    data = invoice_pdf_data(InvoiceService(env.database).get_with_items(invoice['id']))
    assert data['deposit'] == DEPOSIT
    assert 'Deposit Due (30%)' in text(pdf_service().generate_invoice_html(data))


def printed_estimate(template, schedule):
    return text(pdf_service().generate_estimate_html({
        'estimate_number': 'EST-1', 'estimate_date': '2026-11-30',
        'company': {'name': 'Acme Restoration'}, 'client': {'name': 'Jane Homeowner'},
        'items': [{'name': 'Work', 'quantity': 1, 'unit': 'EA', 'rate': 10000, 'taxable': False}],
        'sections': [], 'payment_schedule': schedule,
    }, template_type=template))


@pytest.mark.parametrize('template', ['estimate', 'invoice'])
def test_an_estimate_shows_the_deposit_and_what_is_left(template):
    page = printed_estimate(template, [IN_SCHEDULE])
    assert 'Total Estimate $10,000.00' in page
    assert 'Deposit Due Upon signing $3,000.00 (30%)' in page
    assert 'Remaining Balance Upon completion $7,000.00' in page

    start = {'label': 'Upon start', 'type': 'fixed', 'value': 7000}
    page = printed_estimate(template, [IN_SCHEDULE, start])
    assert 'Upon start $7,000.00' in page and 'Remaining Balance' not in page


@pytest.mark.parametrize('template', ['estimate', 'invoice'])
def test_an_estimate_without_one_is_as_before(template):
    assert 'Payment Schedule' not in printed_estimate(template, [])
    page = printed_estimate(template, [{'label': 'Deposit', 'type': 'percentage', 'value': 30.0}])
    assert 'Deposit $3,000.00 (30.0%)' in page
    assert 'Deposit Due' not in page and 'Remaining Balance' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_it_can_be_called_a_down_payment(variant):
    terms = {**DEPOSIT, 'label': 'Down Payment', 'type': 'fixed', 'value': 5000}
    page = printed_invoice(variant, deposit=terms)
    assert ('$5,000.00 USD down payment due upon signing' in page
            or 'Down Payment Due upon signing $5,000.00' in page)
    assert 'Down Payment Due $5,000.00 Upon signing' in page
    assert 'Remaining Balance $5,000.00 Upon completion' in page
    assert 'Deposit' not in page


@pytest.mark.parametrize('template', ['estimate', 'invoice'])
def test_an_estimate_can_call_it_a_down_payment(template):
    page = printed_estimate(template, [{**IN_SCHEDULE, 'label': 'Down Payment'}])
    assert 'Down Payment Due Upon signing $3,000.00 (30%)' in page and 'Deposit' not in page


@pytest.mark.parametrize('variant', VARIANTS)
def test_part_now_and_all_of_it_before_work_starts(env, variant):  # noqa: F811
    """$10,000 of work less a $1,500 deduction: $8,500 owed, all of it before
    work starts, $5,000 of it now"""
    work = [
        {'name': 'Interior Drywall & Paint', 'quantity': 1, 'rate': 4000},
        {'name': '2nd Floor Bathroom Rough-In', 'quantity': 1, 'rate': 6000},
    ]
    terms = {'label': 'Down Payment', 'type': 'fixed', 'value': 5000,
             'due_label': 'Now', 'balance_due_label': 'Before work starts'}
    invoice = new_invoice(
        env, items=work, sections=None, payments=[], tax_rate=0, deposit=terms, show_insurance=False,
        insurance=None,
        adjustments=[{'name': 'Deduction', 'percentage': 0, 'fixed_amount': 1500, 'type': 'subtract', 'order': 1}],
    )
    assert (invoice['total'], invoice['balance_due']) == (8500, 8500)

    def page():
        data = invoice_pdf_data(InvoiceService(env.database).get_with_items(invoice['id']))
        return text(pdf_service().generate_invoice_html(data, template_variant=variant))

    first = page()
    assert 'Total $8,500.00' in first
    assert ('$5,000.00 USD down payment due now' in first or 'Down Payment Due now $5,000.00' in first)
    assert 'Down Payment Due $5,000.00 Now' in first
    assert 'Remaining Balance $3,500.00 Before work starts' in first

    url = f"{INVOICES}/{invoice['id']}"
    paid = env.api.post(f'{url}/payments', json={
        'amount': 5000, 'date': '2026-12-01', 'label': 'Down Payment Paid'})
    assert paid.status_code == 200, paid.text
    assert paid.json()['balance_due'] == 3500

    then = page()
    assert 'Down Payment Paid (December 01, 2026) -$5,000.00' in then
    assert ('$3,500.00 USD due before work starts' in then
            or 'Balance Due before work starts $3,500.00' in then)
    assert 'Balance Due $3,500.00' in then
    assert 'Down Payment Due' not in then and 'Remaining Balance' not in then
