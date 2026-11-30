"""The note at the top of an invoice prints at its line items' size, whatever
sizes are saved inside it. Its wrapper was a <p>, which the notes' own <p>s
close at once, so its size never applied."""

from pathlib import Path
import re
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_deposit import invoice_data, pdf_service  # noqa: E402

# Layout -> the rule that sizes its line items
ITEM_RULE = {'a': '.line-row', 'b': '.items-table td', 'c': '.items-table td'}


def font_size(html, selector):
    rule = re.search(r'^ *' + re.escape(selector) + r' \{([^}]*)\}', html, re.M).group(1)
    return re.search(r'font-size: (\d+px)', rule).group(1)


@pytest.mark.parametrize('variant', ITEM_RULE)
def test_the_note_is_the_line_items_size(variant):
    html = pdf_service().generate_invoice_html(invoice_data(notes='A note'), template_variant=variant)
    assert '<div class="header-note"><p>A note</p></div>' in html
    assert font_size(html, '.header-note') == font_size(html, ITEM_RULE[variant])
    assert re.search(r'\.header-note \* \{\s*font-size: inherit !important;', html)


@pytest.mark.parametrize('variant', ITEM_RULE)
def test_without_a_note_there_is_no_gap_for_one(variant):
    html = pdf_service().generate_invoice_html(invoice_data(notes=''), template_variant=variant)
    assert 'class="header-note"' not in html
