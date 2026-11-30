"""
A deposit still to be paid, as an invoice or estimate prints it.

It never changes the document's total: it says how much of the total is due
first, and what is left after it. The editors work it out the same way
(frontend/src/utils/deposit.ts).

Deposit terms: label ("Deposit" or "Down Payment"), type ('percentage' of the total, or 'fixed' dollars), value,
due_label ("Upon signing") and balance_due_label, when the rest is due
("Upon completion"). An invoice keeps them in its `deposit` column, an
estimate in its payment schedule, as the entry marked is_deposit.
"""

import re
from decimal import Decimal
from typing import Any, Dict, List, Optional

from app.common.utils.money import to_cents

ZERO = Decimal('0.00')

# First words that read on after "due", so drop their capital. Anything else
# (a month, a date) is left as typed.
_SENTENCE_WORDS = {'now', 'immediately', 'today', 'upon', 'on', 'at', 'before', 'by', 'within', 'when', 'after', 'prior', 'once', 'in'}


def _share(terms: Dict[str, Any], total: Any) -> Decimal:
    """A percentage of the total, or fixed dollars"""
    value = Decimal(str(terms.get('value') or 0))
    if terms.get('type') == 'fixed':
        return to_cents(value)
    return to_cents(Decimal(str(total or 0)) * value / 100)


def deposit_amount(deposit: Optional[Dict[str, Any]], total: Any) -> Decimal:
    """The deposit in dollars; never more than the total, 0 without one"""
    if not deposit:
        return ZERO
    return max(ZERO, min(_share(deposit, total), to_cents(total)))


def due_in_sentence(label: Optional[str]) -> str:
    """A due label as it reads after the word "due": "Upon signing" and
    "Due upon signing" both give "upon signing"; "12/05/2026" stays"""
    text = re.sub(r'^due\s+', '', (label or '').strip(), flags=re.IGNORECASE)
    first = text.split(' ', 1)[0]
    if first.lower() in _SENTENCE_WORDS:
        text = first.lower() + text[len(first):]
    return text


def _name(deposit: Dict[str, Any]) -> str:
    return _label(deposit, 'label') or 'Deposit'


def _percent(deposit: Dict[str, Any]) -> Optional[float]:
    return float(deposit.get('value') or 0) if deposit.get('type') != 'fixed' else None


def _label(deposit: Dict[str, Any], key: str) -> str:
    return (deposit.get(key) or '').strip()


def invoice_deposit(
    deposit: Optional[Dict[str, Any]], total: Any, payments: Optional[List[Dict[str, Any]]],
) -> Optional[Dict[str, Any]]:
    """What an invoice prints while its deposit is still due; None when it
    has no deposit, or its payments already cover it. Payments count toward
    the deposit first."""
    paid = sum((to_cents(p.get('amount')) for p in payments or []), ZERO)
    whole = deposit_amount(deposit, total)
    due = whole - paid
    if not deposit or due <= ZERO:
        return None
    return {
        'name': _name(deposit),
        'amount': float(due),
        # Part of it is paid: what's left is no longer that percentage
        'percent': _percent(deposit) if not paid else None,
        'due': _label(deposit, 'due_label'),
        'due_sentence': due_in_sentence(deposit.get('due_label')),
        'remaining': float(to_cents(total) - whole),
        'remaining_due': _label(deposit, 'balance_due_label'),
    }


def balance_due_label(deposit: Optional[Dict[str, Any]], total: Any) -> str:
    """When an invoice's balance is due, if its deposit terms say so in place
    of the due date; it still holds once the deposit is paid"""
    return _label(deposit, 'balance_due_label') if deposit and deposit_amount(deposit, total) > ZERO else ''


def schedule_deposit(schedule: Optional[List[Dict[str, Any]]], total: Any) -> Optional[Dict[str, Any]]:
    """What an estimate prints for the deposit in its payment schedule, and
    what the whole schedule leaves; None when the schedule has no deposit"""
    deposit = next((entry for entry in schedule or [] if entry.get('is_deposit')), None)
    amount = deposit_amount(deposit, total)
    if amount <= ZERO:
        return None
    others = sum((_share(e, total) for e in schedule if e is not deposit), ZERO)
    return {
        'name': _name(deposit),
        'amount': float(amount),
        'percent': _percent(deposit),
        'remaining': float(max(ZERO, to_cents(total) - amount - others)),
        'remaining_due': _label(deposit, 'balance_due_label'),
    }


def deposit_from_schedule(schedule: Optional[List[Dict[str, Any]]]) -> Optional[Dict[str, Any]]:
    """An estimate's deposit, for the invoice made from it. One typed in as a
    plain "Deposit" or "Down Payment" entry counts too."""
    entries = schedule or []
    deposit = next((e for e in entries if e.get('is_deposit')), None) or next(
        (e for e in entries if (e.get('label') or '').strip().lower() in ('deposit', 'down payment')), None
    )
    if not deposit or not deposit.get('value'):
        return None
    return {
        'label': _name(deposit),
        'type': deposit.get('type') or 'percentage',
        'value': deposit['value'],
        'due_label': deposit.get('due_label'),
        'balance_due_label': deposit.get('balance_due_label'),
    }
