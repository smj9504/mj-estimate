"""The optional summary on invoices and estimates: blocks of amounts (added up
for them) and text, printed below the totals and never part of them. Saving
goes through the real routes on a throwaway SQLite database; printing renders
the real templates (both as in test_deposit)."""

from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_document_duplicate import (  # noqa: E402,F401
    ESTIMATES, INVOICES, duplicate, env, new_estimate, new_invoice,
)
from test_deposit import VARIANTS, invoice_data, pdf_service, text  # noqa: E402
from app.common.utils.document_summary import summary_to_print  # noqa: E402
from app.domains.estimate.service import EstimateService  # noqa: E402
from app.domains.invoice.pdf_data import invoice_pdf_data  # noqa: E402
from app.domains.invoice.service import InvoiceService  # noqa: E402


def line(label, amount, is_deduction=False):
    return {'label': label, 'amount': amount, 'is_deduction': is_deduction}


def amounts(title, *lines, total_label=''):
    return {'type': 'amounts', 'title': title, 'lines': list(lines), 'total_label': total_label, 'text': ''}


def words(title, body):
    return {'type': 'text', 'title': title, 'lines': [], 'total_label': '', 'text': body}


COMPLETION = 'The total agreed cost to fully complete the 2nd Floor Bathroom is $13,000.'
# The layout it was asked for with
SUMMARY = [
    amounts(
        'Summary',
        line('Interior Drywall & Paint', 4000),
        line('2nd Floor Bathroom Rough-In', 6000),
        line('Deduction', 1500, is_deduction=True),
        total_label='Work Completed to Date',
    ),
    words('Bathroom Completion', COMPLETION),
    amounts('', line('Down Payment', 5000)),
]
PRINTED = (
    'Summary Interior Drywall &amp; Paint $4,000.00 2nd Floor Bathroom Rough-In $6,000.00 '
    'Subtotal $10,000.00 Deduction -$1,500.00 Work Completed to Date $8,500.00 '
    f'Bathroom Completion {COMPLETION} Down Payment $5,000.00'
)


def rows(block):
    return [(r['label'], r['amount']) for r in summary_to_print([block])[0]['rows']]


# Adding up

def test_without_deductions_only_a_named_total_prints():
    assert rows(amounts('', line('A', 1), line('B', 2))) == [('A', '$1.00'), ('B', '$2.00')]
    assert rows(amounts('', line('A', 1), line('B', 2), total_label='Both'))[-1] == ('Both', '$3.00')


def test_deductions_come_after_the_subtotal_wherever_they_were_added():
    block = amounts('', line('Off', 5, True), line('A', 20), line('B', 10))
    assert rows(block) == [
        ('A', '$20.00'), ('B', '$10.00'), ('Subtotal', '$30.00'), ('Off', '-$5.00'), ('Total', '$25.00'),
    ]


def test_a_deduction_comes_off_either_way_it_is_typed():
    assert rows(amounts('', line('A', 20), line('Off', -5, True)))[-1] == ('Total', '$15.00')


def test_the_total_can_be_below_zero_and_cents_add_up():
    assert rows(amounts('', line('A', 0.1), line('B', 0.2), line('Off', 1, True)))[-1] == ('Total', '-$0.70')


def test_what_is_empty_does_not_print():
    assert summary_to_print(None) == summary_to_print([]) == []
    assert summary_to_print([amounts('Summary', line('', 0), total_label='Total'), words('', '  ')]) == []


# Saving

def test_an_invoice_saves_its_summary_and_turns_it_off(env):  # noqa: F811
    plain = new_invoice(env)
    assert not plain['summary_blocks']
    invoice = new_invoice(env, summary_blocks=SUMMARY)
    assert invoice['summary_blocks'] == SUMMARY
    assert (invoice['total'], invoice['balance_due']) == (plain['total'], plain['balance_due'])

    url = f"{INVOICES}/{invoice['id']}"
    assert env.api.put(url, json={'notes': 'Hi'}).json()['summary_blocks'] == SUMMARY
    assert env.api.put(url, json={'summary_blocks': SUMMARY[:1]}).json()['summary_blocks'] == SUMMARY[:1]
    assert env.api.put(url, json={'summary_blocks': []}).json()['summary_blocks'] == []
    assert not env.api.get(url).json()['summary_blocks']


@pytest.mark.parametrize('estimate_type', ['standard', 'insurance'])
def test_an_estimate_saves_its_summary_and_turns_it_off(env, estimate_type):  # noqa: F811
    plain = new_estimate(env)
    estimate = new_estimate(env, estimate_type=estimate_type, summary_blocks=SUMMARY)
    assert estimate['summary_blocks'] == SUMMARY
    assert estimate['total_amount'] == plain['total_amount']

    url = f"{ESTIMATES}/{estimate['id']}"
    assert env.api.put(url, json={'summary_blocks': SUMMARY[:1]}).json()['summary_blocks'] == SUMMARY[:1]
    assert env.api.put(url, json={'summary_blocks': []}).status_code == 200
    assert not env.api.get(url).json()['summary_blocks']


def test_copies_and_conversions_bring_it(env):  # noqa: F811
    invoice = new_invoice(env, summary_blocks=SUMMARY)
    assert duplicate(env, INVOICES, invoice['id'])['summary_blocks'] == SUMMARY
    estimate = new_estimate(env, summary_blocks=SUMMARY)
    assert duplicate(env, ESTIMATES, estimate['id'])['summary_blocks'] == SUMMARY
    converted = EstimateService(env.database).convert_to_invoice(estimate['id'])
    assert converted['summary_blocks'] == SUMMARY


# Printing

@pytest.mark.parametrize('variant', VARIANTS)
def test_an_invoice_prints_it_below_its_own_total(variant):
    def page(**changes):
        return text(pdf_service().generate_invoice_html(invoice_data(**changes), template_variant=variant))
    with_it = page(summary_blocks=SUMMARY)
    assert PRINTED in with_it
    assert with_it.index('Amount Due $10,000.00') < with_it.index(PRINTED)
    # Nothing else on the page changes, and without one there's nothing
    assert with_it.replace(PRINTED + ' ', '').replace(' ' + PRINTED, '') == page() == page(summary_blocks=[])


@pytest.mark.parametrize('template', ['estimate', 'invoice'])
def test_an_estimate_prints_it_below_its_own_total(template):
    def page(blocks):
        return text(pdf_service().generate_estimate_html({
            'estimate_number': 'EST-1', 'estimate_date': '2026-11-30',
            'company': {'name': 'Acme Restoration'}, 'client': {'name': 'Jane Homeowner'},
            'items': [{'name': 'Work', 'quantity': 1, 'unit': 'EA', 'rate': 777, 'taxable': False}],
            'sections': [], 'summary_blocks': blocks,
        }, template_type=template))
    with_it = page(SUMMARY)
    assert with_it.index('Total Estimate $777.00') < with_it.index(PRINTED)
    assert 'Work Completed' not in page([]) and page([]) == page(None)


def test_typed_text_is_not_markup_and_keeps_its_lines():
    blocks = [words('<b>T</b>', 'One\nTwo <script>'), amounts('', line('<i>x</i>', 1), total_label='<u>t</u>')]
    html = pdf_service().generate_invoice_html(invoice_data(summary_blocks=blocks))
    for tag in ('<b>T', '<script>', '<i>x', '<u>t'):
        assert tag not in html
    assert 'One\nTwo' in html and 'pre-line' in html


def test_a_saved_invoice_prints_it(env):  # noqa: F811
    invoice = new_invoice(env, summary_blocks=SUMMARY)
    data = invoice_pdf_data(InvoiceService(env.database).get_with_items(invoice['id']))
    assert PRINTED in text(pdf_service().generate_invoice_html(data))
