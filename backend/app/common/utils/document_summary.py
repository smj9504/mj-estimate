"""
The summary an invoice or estimate can print below its totals.

It's a list of blocks, printed one under another with a line between them:
amounts (lines, deductions and a total worked out from them) or text. It only
says what it says - the document's own total never comes from it. The editors
add it up the same way (frontend/src/utils/documentSummary.ts).
"""

from decimal import Decimal
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from app.common.utils.money import to_cents


class SummaryLine(BaseModel):
    label: str = Field('', max_length=255)
    amount: float = 0
    # Taken off the subtotal; its amount is entered without a minus sign
    is_deduction: bool = False


class SummaryBlock(BaseModel):
    type: Literal['amounts', 'text'] = 'amounts'
    title: str = Field('', max_length=255)
    lines: List[SummaryLine] = []  # amounts
    total_label: str = Field('', max_length=255)  # amounts: e.g. 'Work Completed to Date'
    text: str = Field('', max_length=10000)  # text


def _money(value: Decimal) -> str:
    return f"{'-' if value < 0 else ''}${abs(value):,.2f}"


def _amounts(block: Dict[str, Any]) -> Dict[str, Any]:
    """Lines, then with deductions a subtotal, the deductions and the total.
    Without any, the total prints only if it's named."""
    lines = [l for l in block.get('lines') or [] if (l.get('label') or '').strip() or l.get('amount')]
    charges = [(l, to_cents(l.get('amount'))) for l in lines if not l.get('is_deduction')]
    deductions = [(l, -abs(to_cents(l.get('amount')))) for l in lines if l.get('is_deduction')]
    subtotal = sum((amount for _, amount in charges), Decimal('0.00'))
    total = subtotal + sum((amount for _, amount in deductions), Decimal('0.00'))
    total_label = (block.get('total_label') or '').strip()

    def rows(entries):
        return [{'label': (l.get('label') or '').strip(), 'amount': _money(a), 'kind': 'line'} for l, a in entries]

    printed = rows(charges)
    if deductions:
        printed.append({'label': 'Subtotal', 'amount': _money(subtotal), 'kind': 'subtotal'})
        printed += rows(deductions)
    if lines and (deductions or total_label):
        printed.append({'label': total_label or 'Total', 'amount': _money(total), 'kind': 'total'})
    return {'rows': printed, 'text': ''}


def summary_to_print(blocks: Optional[List[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    """The blocks with something in them, added up and ready to print"""
    printed = []
    for block in blocks or []:
        if block.get('type') == 'text':
            content = {'rows': [], 'text': (block.get('text') or '').strip()}
        else:
            content = _amounts(block)
        title = (block.get('title') or '').strip()
        if content['rows'] or content['text'] or (title and block.get('type') == 'text'):
            printed.append({'title': title, **content})
    return printed
