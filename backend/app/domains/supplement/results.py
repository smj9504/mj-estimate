"""What the carrier answered on a supplement, against what was sent.

  - A supplement's bid items go out together, but the answers come back one
    by one, a few together, or all in one figure. Each answer is a
    SupplementResult naming the bid items it covers. Items answered in one
    figure share its bundled_amount and stay one row in the comparison: how
    much of it was for each item is not known.
  - An item answered again goes by its newest approved or denied answer. A
    "revision needed" answer changes no amount, so what was approved before
    it still stands.
  - What was sent is counted as the supplement's total counts it: the
    Xactimate estimate without the items already inside it.
  - The final approved amount is confirmed by a person, not summed here: a
    supplement can cover only part of what the carrier pays for.
"""

import uuid
from datetime import datetime, time, timezone
from typing import Any, Dict, List, Optional, Tuple

DECIDED = ('approved', 'denied')
# The supplement is with the carrier at the latest once an answer is in
BEFORE_REVIEW = ('identified', 'in_progress', 'submitted')
SETTLED = ('approved', 'denied')
# The key of an answer to a supplement that has no bid items
WHOLE = ''


def requested_amounts(items: List[Any]) -> Dict[str, float]:
    """{bid item id: what it adds to the supplement's total}. The Xactimate
    estimate counts without the "In Xact" items, which count as their own."""
    in_xact = sum(
        float(i.custom_amount or 0) for i in items
        if i.included_in_xactimate and i.estimate_type != 'xactimate'
    )
    xactimate = [i for i in items if i.estimate_type == 'xactimate']
    amounts = {}
    for item in items:
        amount = float(item.custom_amount or 0)
        if item.estimate_type == 'xactimate':
            # A supplement has one Xactimate estimate; of several, the last counts
            amount = max(amount - in_xact, 0.0) if item is xactimate[-1] else 0.0
        amounts[str(item.id)] = round(amount, 2)
    return amounts


def whole_amount(supplement: Any) -> float:
    if supplement.request_type == 'estimate_request':
        return float(supplement.our_estimate_amount or 0)
    return float(supplement.supplement_amount or 0)


def _key(line: Dict[str, Any]) -> str:
    return str(line.get('bid_item_id') or WHOLE)


def _bundle(result: Any) -> List[Dict[str, Any]]:
    """The lines the result's one figure is for"""
    if result.bundled_amount is None:
        return []
    return [ln for ln in result.lines or [] if ln['outcome'] == 'approved']


def result_amount(result: Any) -> Optional[float]:
    """What the answer approved; None when it decided nothing"""
    lines = result.lines or []
    if not any(ln['outcome'] in DECIDED for ln in lines):
        return None
    own = sum(float(ln.get('approved_amount') or 0) for ln in lines)
    return round(own + float(result.bundled_amount or 0), 2)


def newest_first(results: List[Any]) -> List[Any]:
    def order(result):
        created = result.created_at
        if created is not None and created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        return result.result_date, created.timestamp() if created else 0
    return sorted(results, key=order, reverse=True)


def _names(lines: List[Dict[str, Any]]) -> str:
    return ', '.join(ln.get('title') or ln.get('estimate_type') or 'an item' for ln in lines)


def review(supplement: Any, items: List[Any], results: List[Any]) -> Dict[str, Any]:
    """The comparison of what was sent and what was approved (SupplementReview).

    Raises ValueError when the answers can't be added up without counting an
    amount twice: only some of the items one figure was for were answered again.
    """
    ordered = newest_first(results)
    latest: Dict[str, str] = {}
    decided: Dict[str, Tuple[Any, Dict[str, Any]]] = {}
    for result in ordered:
        for line in result.lines or []:
            latest.setdefault(_key(line), line['outcome'])
            if line['outcome'] in DECIDED:
                decided.setdefault(_key(line), (result, line))

    for result in ordered:
        bundle = _bundle(result)
        again = [ln for ln in bundle if decided[_key(ln)][0] is not result]
        if again and len(again) < len(bundle):
            raise ValueError(
                f"{_names(bundle)} were approved in one amount on "
                f"{result.result_date:%m/%d/%Y}, and only {_names(again)} has a newer answer, so "
                "the rest of that amount can't be worked out. Give that result an amount per "
                "item, or have the newer one cover the same items."
            )

    requested = requested_amounts(items)
    names = {
        str(i.id): {'bid_item_id': str(i.id), 'estimate_type': i.estimate_type, 'title': i.title or ''}
        for i in items
    }
    if WHOLE in latest and items:
        if len(latest) > 1:
            raise ValueError(
                "An earlier result is for the whole supplement. Edit it to say which bid items "
                "it covers first."
            )
        groups = [(WHOLE, list(names))]
    elif not items:
        requested = {WHOLE: whole_amount(supplement)}
        names = {WHOLE: {'bid_item_id': None, 'estimate_type': None, 'title': supplement.title or ''}}
        groups = [(WHOLE, [WHOLE])] if requested[WHOLE] or latest else []
    else:
        groups = [(key, [key]) for key in names]

    rows: List[Dict[str, Any]] = []
    done = set()
    for key, covers in groups:
        if key in done:
            continue
        approved = None
        if key in decided:
            result, line = decided[key]
            bundle = _bundle(result)
            if line in bundle:
                approved = float(result.bundled_amount)
                if key != WHOLE:
                    covers = [k for k in names if k in {_key(ln) for ln in bundle}]
            else:
                approved = float(line.get('approved_amount') or 0)
        done.update(covers)
        asked = round(sum(requested[k] for k in covers), 2)
        answers = {latest.get(k) for k in (covers if key != WHOLE else [WHOLE])}
        if 'revision_needed' in answers:
            outcome = 'revision_needed'
        elif approved is None:
            outcome = 'pending'
        elif approved <= 0:
            outcome = 'denied'
        else:
            outcome = 'partial' if approved < asked - 0.005 else 'approved'
        rows.append({
            'items': [names[k] for k in covers],
            'requested_amount': asked, 'approved_amount': approved, 'outcome': outcome,
        })

    answered = [r for r in rows if r['approved_amount'] is not None]
    return {
        'rows': rows,
        'requested_total': round(sum(r['requested_amount'] for r in rows), 2),
        'answered_total': round(sum(r['requested_amount'] for r in answered), 2),
        'approved_total': round(sum(r['approved_amount'] for r in answered), 2) if answered else None,
        'open_count': sum(len(r['items']) for r in rows if r['approved_amount'] is None),
    }


def as_dict(result: Any) -> Dict[str, Any]:
    return {
        'id': str(result.id),
        'supplement_id': str(result.supplement_id),
        'result_date': result.result_date,
        'received_from': result.received_from,
        'notes': result.notes,
        'bundled_amount': None if result.bundled_amount is None else float(result.bundled_amount),
        'lines': result.lines or [],
        'approved_amount': result_amount(result),
        'negotiation_id': str(result.negotiation_id) if result.negotiation_id else None,
        'document_file_id': result.document_file_id,
        'document_file_name': result.document_file_name,
        'created_at': result.created_at,
    }


def load(session, supplement_ids: List[str]) -> Dict[str, Tuple[Any, List[Any], List[Any]]]:
    """{supplement id: (supplement, its bid items, its results)}"""
    from app.domains.supplement.models import BidItemEstimate, SupplementRequest, SupplementResult

    if not supplement_ids:
        return {}
    found = {
        str(s.id): (s, [], [])
        for s in session.query(SupplementRequest).filter(SupplementRequest.id.in_(supplement_ids)).all()
    }
    for index, model in ((1, BidItemEstimate), (2, SupplementResult)):
        for row in session.query(model).filter(
            model.supplement_id.in_(list(found))
        ).order_by(model.created_at).all():
            found[str(row.supplement_id)][index].append(row)
    return found


def attach(session, dicts: List[Dict[str, Any]]) -> None:
    """Put the results and the comparison on supplement dicts"""
    loaded = load(session, [str(d['id']) for d in dicts])
    for d in dicts:
        if str(d['id']) in loaded:
            supplement, items, results = loaded[str(d['id'])]
            d['results'] = [as_dict(r) for r in newest_first(results)]
            d['review'] = review(supplement, items, results)


def _load_to_change(session, supplement_id: str) -> Optional[Tuple[Any, List[Any], List[Any]]]:
    """load() for one supplement, one change at a time: two answers saved at
    once could each pass review()'s check and not add up together"""
    from app.domains.supplement.models import SupplementRequest

    session.query(SupplementRequest.id).filter(
        SupplementRequest.id == str(supplement_id)
    ).with_for_update().first()
    return load(session, [str(supplement_id)]).get(str(supplement_id))


def _lines(data: Dict[str, Any], supplement: Any, items: List[Any],
           old: Any) -> Tuple[List[Dict[str, Any]], Optional[float]]:
    """(lines, bundled amount) to store for an answer as entered"""
    by_id = {str(i.id): i for i in items}
    requested = requested_amounts(items)
    # An answer edited later keeps what was asked for when it came
    asked_then = {_key(ln): ln['requested_amount'] for ln in (old.lines or [])} if old else {}
    bundled = data.get('bundled_amount')

    lines, seen = [], set()
    for entered in data['lines']:
        key = str(entered.get('bid_item_id') or WHOLE)
        if key in seen:
            raise ValueError("A bid item is listed twice")
        seen.add(key)
        if key == WHOLE and items:
            raise ValueError("Pick the bid items this result covers")
        if key != WHOLE and key not in by_id:
            raise ValueError("A bid item on this result is no longer on the supplement")
        item = by_id.get(key)
        title = (item.title if item else supplement.title) or ''
        outcome = entered['outcome']
        amount = entered.get('approved_amount')
        if outcome == 'approved':
            if bundled is not None:
                amount = None
            elif not amount or amount <= 0:
                raise ValueError(f"Enter the approved amount for {title or 'the item'}, or mark it denied")
        else:
            amount = 0.0 if outcome == 'denied' else None
        lines.append({
            'bid_item_id': key or None,
            'estimate_type': item.estimate_type if item else None,
            'title': title,
            'requested_amount': asked_then.get(key, requested[key] if item else whole_amount(supplement)),
            'outcome': outcome,
            'approved_amount': None if amount is None else round(float(amount), 2),
        })

    if bundled is None:
        return lines, None
    approved = [ln for ln in lines if ln['outcome'] == 'approved']
    if not approved:
        raise ValueError("An approved amount needs at least one approved item")
    if bundled <= 0:
        raise ValueError("Enter the approved amount, or mark the items denied")
    if len(approved) == 1:
        approved[0]['approved_amount'] = round(float(bundled), 2)
        return lines, None
    return lines, round(float(bundled), 2)


def _document(session, supplement: Any, data: Dict[str, Any]) -> Dict[str, Any]:
    """The answer's document: a revision on the claim, or a PDF of its own"""
    from app.domains.client.models import ClaimNegotiation
    from app.domains.file.models import File

    negotiation_id, file_id = data.get('negotiation_id'), data.get('document_file_id')
    if negotiation_id and not session.query(ClaimNegotiation.id).filter(
        ClaimNegotiation.id == str(negotiation_id),
        ClaimNegotiation.claim_id == supplement.claim_id,
    ).first():
        raise ValueError("That insurance estimate is not on this claim")
    name = None
    # A revision has its own PDF; don't keep a second one
    if negotiation_id:
        file_id = None
    if file_id:
        stored = session.query(File).filter(File.id == file_id, File.is_active.is_(True)).first()
        if not stored:
            raise ValueError("The PDF could not be found. Upload it again.")
        name = data.get('document_file_name') or stored.original_name
    return {
        'negotiation_id': str(negotiation_id) if negotiation_id else None,
        'document_file_id': file_id or None,
        'document_file_name': name,
    }


def _log(session, supplement: Any, title: str, description: str, staff_id: Any = None) -> None:
    from app.domains.client.models import ClaimActivity

    session.add(ClaimActivity(
        claim_id=supplement.claim_id, activity_type='supplement_result',
        title=title, description=description,
        related_entity_type='supplement', related_entity_id=supplement.id,
        created_by_id=staff_id,
    ))


def _follow_answers(session, supplement: Any, items: List[Any], results: List[Any], touched: set) -> None:
    """Bid item statuses go by their newest answer, and a supplement with an
    answer is under review"""
    from app.domains.client.models import Claim

    newest: Dict[str, Tuple[Any, str]] = {}
    for result in newest_first(results):
        for line in result.lines or []:
            newest.setdefault(_key(line), (result, line['outcome']))
    for item in items:
        if str(item.id) in newest:
            result, item.status = newest[str(item.id)]
            item.pa_response_date = datetime.combine(result.result_date, time(12, 0), tzinfo=timezone.utc)
        elif str(item.id) in touched:
            # Its only answer was taken back
            item.status = 'sent' if item.sent_to_pa_date else 'draft'
            item.pa_response_date = None

    if results and supplement.status in BEFORE_REVIEW:
        supplement.status = 'under_review'
        claim = session.query(Claim).filter(Claim.id == supplement.claim_id).first()
        if claim:
            claim.supplement_status = 'under_review'
    session.flush()


def save(session, supplement_id: str, data: Dict[str, Any], *,
         result_id: Optional[str] = None, staff_id: Any = None) -> Optional[Any]:
    """Record an answer, or save an edit to one. None when there is no such
    supplement or result; ValueError, before anything is written, says what is
    wrong with the answer."""
    from app.domains.supplement.models import SupplementResult

    loaded = _load_to_change(session, supplement_id)
    if not loaded:
        return None
    supplement, items, results = loaded
    result = next((r for r in results if str(r.id) == str(result_id)), None)
    if result_id and result is None:
        return None

    lines, bundled = _lines(data, supplement, items, result)
    values = {
        'result_date': data['result_date'],
        'received_from': (data.get('received_from') or '').strip() or None,
        'notes': (data.get('notes') or '').strip() or None,
        'lines': lines, 'bundled_amount': bundled,
        **_document(session, supplement, data),
    }
    touched = {_key(ln) for ln in lines}
    if result is None:
        result = SupplementResult(
            id=str(uuid.uuid4()), supplement_id=supplement.id,
            created_at=datetime.now(timezone.utc), created_by_id=staff_id, **values,
        )
        results.append(result)
        review(supplement, items, results)
        session.add(result)
        amount = result_amount(result)
        _log(
            session, supplement, 'Supplement result received',
            f"{_names(lines)}: " + (
                'revision needed' if amount is None
                else f"${amount:,.2f} approved of ${sum(ln['requested_amount'] for ln in lines):,.2f} sent"
            ), staff_id,
        )
    else:
        touched |= {_key(ln) for ln in result.lines or []}
        for name, value in values.items():
            setattr(result, name, value)
        review(supplement, items, results)
    session.flush()
    _follow_answers(session, supplement, items, results, touched)
    return result


def remove(session, supplement_id: str, result_id: str) -> bool:
    loaded = _load_to_change(session, supplement_id)
    result = loaded and next((r for r in loaded[2] if str(r.id) == str(result_id)), None)
    if not result:
        return False
    supplement, items, results = loaded
    left = [r for r in results if r is not result]
    review(supplement, items, left)
    session.delete(result)
    _follow_answers(session, supplement, items, left, {_key(ln) for ln in result.lines or []})
    return True


def rebuild_project(session, claim_id: Any) -> Optional[Any]:
    """The claim's Rebuild project, the newest when it has several"""
    from app.domains.rebuild.models import RebuildProject

    return session.query(RebuildProject).filter(
        RebuildProject.claim_id == claim_id
    ).order_by(RebuildProject.created_at.desc()).first()


def finalize(session, supplement_id: str, amount: float, *,
             update_rebuild: bool = True, staff_id: Any = None) -> Optional[Any]:
    """Settle the supplement at the amount approved in the end. The Rebuild
    project takes it as its insurance estimate amount, and is made if the
    claim has none."""
    from app.domains.client.models import Claim
    from app.domains.rebuild.auto_create import ensure_rebuild_project
    from app.domains.supplement.models import SupplementRequest

    supplement = session.query(SupplementRequest).filter(SupplementRequest.id == supplement_id).first()
    if not supplement:
        return None
    amount = round(float(amount), 2)
    now = datetime.now(timezone.utc)
    supplement.final_approved_amount = amount
    supplement.approved_finalized_at = now
    supplement.response_date = supplement.response_date or now
    supplement.status = 'approved' if amount > 0 else 'denied'
    claim = session.query(Claim).filter(Claim.id == supplement.claim_id).first()
    if claim:
        claim.supplement_status = supplement.status

    if update_rebuild and amount > 0:
        project = rebuild_project(session, supplement.claim_id)
        if project:
            project.insurance_estimate_amount = amount
        else:
            ensure_rebuild_project(
                session, claim, reason='the supplement was approved', insurance_estimate_amount=amount,
            )
    _log(session, supplement, 'Final approved amount set', f"${amount:,.2f}", staff_id)
    session.flush()
    return supplement
