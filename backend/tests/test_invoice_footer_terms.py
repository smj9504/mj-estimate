"""The footer terms close the invoice in a gray box, in every layout. The box
isn't printed for terms with nothing to show: a cleared editor can leave a <br>."""

from pathlib import Path
import re
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_deposit import VARIANTS, invoice_data, pdf_service  # noqa: E402

BOX = '<div class="payment-terms">'


def invoice_html(variant, terms):
    return pdf_service().generate_invoice_html(invoice_data(payment_terms=terms), template_variant=variant)


@pytest.mark.parametrize('variant', VARIANTS)
def test_the_terms_print_in_a_gray_box_below_the_totals(variant):
    html = invoice_html(variant, 'This invoice replaces INV-1.')
    assert f'{BOX}<p>This invoice replaces INV-1.</p></div>' in html
    assert html.index('<div class="footer-total">') < html.index(BOX)
    rule = re.search(r'^ *\.payment-terms \{([^}]*)\}', html, re.M).group(1)
    assert 'background: #f5f5f5;' in rule


@pytest.mark.parametrize('variant', VARIANTS)
@pytest.mark.parametrize('terms', [None, '', '  ', '<br>', '<div><br></div>', '<p>&nbsp;</p>'])
def test_there_is_no_empty_box(variant, terms):
    assert BOX not in invoice_html(variant, terms)


def test_a_picture_alone_is_something_to_show():
    assert BOX in invoice_html('a', '<img src="data:image/png;base64,AA">')
