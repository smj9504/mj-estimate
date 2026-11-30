"""
Copying a saved invoice or estimate into a new one.

The columns are copied as they are, not put through the checks and totals a
new document gets: what could be saved can be copied, and the copy's amounts
are the original's.
"""

from copy import deepcopy
from datetime import datetime, timedelta
from typing import Any, Dict, Iterable, Optional, Tuple
from zoneinfo import ZoneInfo

# The row's own identity; the copy gets new ones
IDENTITY = ('id', 'created_at', 'updated_at')

DEFAULT_DAYS = 30


def column_values(row: Any, leave_out: Iterable[str] = ()) -> Dict[str, Any]:
    """Every column's value but the row's identity, ready for a new row"""
    skipped = {*IDENTITY, *leave_out}
    return {
        column.key: deepcopy(getattr(row, column.key))
        for column in type(row).__mapper__.column_attrs
        if column.key not in skipped
    }


def dates_from_today(start: Optional[datetime], end: Optional[datetime]) -> Tuple[datetime, datetime]:
    """Today (US Eastern), and the end date as many days after it as it was
    after the original's start (30 when that isn't known)"""
    today = datetime.combine(datetime.now(ZoneInfo('America/New_York')).date(), datetime.min.time())
    days = (end.date() - start.date()).days if start and end else DEFAULT_DAYS
    if days < 0:
        days = DEFAULT_DAYS
    return today, today + timedelta(days=days)


def first_free_number(session: Any, number_column: Any, number: str) -> str:
    """The number itself, or the next one up that no document has.

    Numbers end in -<sequence>; estimates count what exists, so after a
    deletion the next number can already be taken."""
    prefix, _, sequence = number.rpartition('-')
    width = len(sequence)
    n = int(sequence)
    while session.query(number_column).filter(number_column == number).first() is not None:
        n += 1
        number = f"{prefix}-{n:0{width}d}"
    return number
