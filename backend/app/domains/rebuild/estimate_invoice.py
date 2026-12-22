"""
An invoice made from the carrier's estimate, for a Rebuild project's
completion paperwork (owner, 2026-11-25).

  - One line per room: the room's name, its scope in one line
    (scope_summary.py) and what the estimate prices it at (the RCV of its
    lines). The estimate's other areas (Debris Removal, General...) are lines
    of their own; what the rooms don't add up to (O&P or tax priced on the
    summary) is one more line, so the total is the estimate's RCV.
  - A bedroom's closet is part of the bedroom: one scope and one amount,
    under the bedroom's name (owner, 2026-11-30).
  - Rooms with the same scope are one line, under all their names and at
    what they come to together (owner, 2026-11-30).
  - What is already paid is listed as payments: the deductible, the prior
    payments, and the ACV payment (the carrier's Net Claim: ACV less the
    deductible and the prior payments). They add up to the ACV, so the
    balance due is what the carrier still owes once the work is done.
  - The invoice is dated the day the work was completed, due two weeks later.
  - A supplement's approval doesn't always come as an estimate PDF; the
    invoice can also be made from its approved amounts (approved_plan).

The invoice is a real one (Invoices), issued by the claim's reconstruction
company; its PDF is kept as the project's Invoice completion document. That
document is always the invoice as it is now: whatever reads it (the project's
viewer, its downloads and emails, the client's Document Hub) goes through
current_invoice_pdf, which prints the invoice again once it has changed
(owner, 2026-11-30).
"""

import copy
import hashlib
import logging
import re
import textwrap
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

# Water mitigation is billed on its own job, not the rebuild's
_MITIGATION_SECTION = re.compile(r"mitigation", re.IGNORECASE)
# A listing of lines already priced in the rooms, not more to bill
_LISTING_SECTION = re.compile(r"^labor minimums applied$", re.IGNORECASE)

ADJUSTMENT_LINE = "Overhead & profit, tax and other per estimate"
# Due two weeks after the invoice date, the day the work was completed (owner, 2026-11-25)
DUE_DAYS = 14
NEGATIVE_ADJUSTMENT_LINE = "Adjustment to the estimate's RCV"
# invoice_items.name holds no more; the description, what prints, has it all
ITEM_NAME_MAX = 255
# Lines of an invoice made from a supplement's approved amounts
APPROVED_ESTIMATE_LINE = "Reconstruction per approved estimate"
OTHER_APPROVED_LINE = "Other approved work"
NEGATIVE_APPROVED_LINE = "Adjustment to the approved amount"


def _num(value: Any) -> Optional[float]:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None


def line_amount(item: Dict[str, Any]) -> float:
    """What the estimate prices a line at: its RCV (tax and O&P in it), else
    quantity x unit price plus its tax and O&P"""
    rcv = _num(item.get("rcv"))
    if rcv is not None:
        return rcv
    qty = _num(item.get("quantity")) or 0.0
    price = _num(item.get("unit_price")) or 0.0
    return qty * price + (_num(item.get("tax")) or 0.0) + (_num(item.get("op")) or 0.0)


def _merge_same_work(areas: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Areas with the same scope as one line, where the first of them is:
    "Bedroom, Hallway" / "Replace vinyl floor" at what they add up to (owner,
    2026-11-30). Whatever their level, as the invoice names none; only rooms
    of the same name say theirs ("Hallway (Main Level), Hallway (Level 2)").
    An area without a scope (Debris Removal) stays a line of its own."""
    groups: List[List[Dict[str, Any]]] = []
    by_scope: Dict[str, List[Dict[str, Any]]] = {}
    for area in areas:
        scope = area["description"]
        if scope and scope in by_scope:
            by_scope[scope].append(area)
            continue
        group = [area]
        groups.append(group)
        if scope:
            by_scope[scope] = group

    out = []
    for group in groups:
        names = [a["name"] for a in group]
        shown: List[str] = []
        for a in group:
            repeated = names.count(a["name"]) > 1 and a["level"]
            name = f"{a['name']} ({a['level']})" if repeated else a["name"]
            if name not in shown:
                shown.append(name)
        out.append({
            "name": ", ".join(shown),
            "description": group[0]["description"],
            "amount": round(sum(a["amount"] for a in group), 2),
        })
    return out


def billed_areas(parsed: Dict[str, Any]) -> List[Dict[str, Any]]:
    """[{name, description, amount}] in the estimate's order: each room (a
    subroom with the room before it, a closet with its bedroom) and each
    other area, with its scope in one line and the RCV of its lines; those
    with the same scope together (_merge_same_work). Water mitigation is left
    out."""
    from app.domains.rebuild.scope_summary import (
        _MITIGATION, _SUBROOM, _area_line, join_closets, summarize_room,
    )

    areas: List[Tuple[Optional[str], str, List[Dict[str, Any]]]] = []
    for sec in parsed.get("standalone_sections") or []:
        name = (sec.get("name") or "").strip()
        if not _MITIGATION_SECTION.search(name) and not _LISTING_SECTION.match(name):
            areas.append((None, name or "General", list(sec.get("line_items") or [])))
    for lv in parsed.get("levels") or []:
        rooms: List[Tuple[str, List[Dict[str, Any]]]] = []
        for rm in lv.get("rooms") or []:
            name = (rm.get("name") or "Room").strip()
            m = _SUBROOM.match(name)
            if m and rooms:
                rooms[-1][1].extend(rm.get("line_items") or [])
                continue
            rooms.append((m.group(1) if m else name, list(rm.get("line_items") or [])))
        areas.extend((lv.get("name"), name, items) for name, items in rooms)
    for sec in parsed.get("appendix_sections") or []:
        name = (sec.get("name") or "").strip()
        if not _MITIGATION_SECTION.search(name) and not _LISTING_SECTION.match(name):
            areas.append((None, name or "General", list(sec.get("line_items") or [])))

    areas = [
        (level, name, [li for li in items if not _MITIGATION.search(li.get("description") or "")])
        for level, name, items in areas
    ]
    out = []
    for level, name, billed in join_closets(areas):
        amount = round(sum(line_amount(li) for li in billed), 2)
        if abs(amount) < 0.005:
            continue
        descs = [(li.get("description") or "").strip() for li in billed]
        out.append({
            "level": level, "name": name,
            "description": _area_line(summarize_room(descs)), "amount": amount,
        })
    return _merge_same_work(out)


def summary_amounts(parsed: Dict[str, Any], neg: Any = None) -> Dict[str, Any]:
    """The estimate's own figures: {rcv, acv, deductible, prior_payments,
    from_summary}. From its summary page (water mitigation coverage left
    out); else the revision's figures as saved when it was uploaded."""
    from app.domains.insurance_extraction.parsers.estimate_summary import (
        _GUIDE_PAGE, _claim_totals_page, _summary_for_blocks,
    )

    # As parse_estimate_summary reads it, keeping each coverage's Net Claim
    pages = [
        [ln.strip() for ln in (text or "").split("\n") if ln.strip()]
        for text in parsed.get("_page_texts") or []
        if not _GUIDE_PAGE.search(text or "")
    ]
    sections = _summary_for_blocks([ln for page in pages for ln in page]) or _claim_totals_page(pages)
    rebuild = [s for s in sections if not _MITIGATION_SECTION.search(s.get("section_name") or "")]
    sections = rebuild or sections
    if sections:
        rcv = sum(s["rcv"] for s in sections)
        acv = sum(s["net_acv"] for s in sections)
        deductible = sum(s["deductible"] for s in sections)
        net_claim = sum(s.get("net_claim") or 0 for s in sections)
        # Net Claim is the ACV less the deductible and the prior payments
        prior = acv - deductible - net_claim if net_claim > 0 else 0.0
        return {
            "rcv": round(rcv, 2), "acv": round(acv, 2), "deductible": round(deductible, 2),
            "prior_payments": round(max(prior, 0.0), 2), "from_summary": True,
        }
    if neg is not None and (_num(getattr(neg, "rcv_amount", None)) or 0) > 0:
        return {
            "rcv": round(float(neg.rcv_amount), 2),
            "acv": round(float(neg.acv_amount or neg.rcv_amount), 2),
            "deductible": round(float(neg.deductible or 0), 2),
            "prior_payments": 0.0, "from_summary": False,
        }
    return {"rcv": None, "acv": None, "deductible": 0.0, "prior_payments": 0.0, "from_summary": False}


def invoice_plan(parsed: Dict[str, Any], neg: Any = None) -> Dict[str, Any]:
    """{lines, total, payments, balance_due, warnings}: what the invoice says"""
    lines = billed_areas(parsed)
    amounts = summary_amounts(parsed, neg)
    warnings: List[str] = []
    rooms_total = round(sum(line["amount"] for line in lines), 2)

    rcv = amounts["rcv"]
    if rcv is None:
        rcv = rooms_total
        warnings.append(
            "The estimate's summary (RCV, ACV, deductible) couldn't be read: the total is what its "
            "lines add up to, and no payments are listed. Check them on the invoice."
        )
    elif not amounts["from_summary"]:
        warnings.append(
            "The estimate's summary page couldn't be read: the RCV, ACV and deductible are the ones "
            "saved with this revision, and no prior payments are listed."
        )

    diff = round(rcv - rooms_total, 2)
    if abs(diff) >= 1.0:
        lines.append({
            "name": ADJUSTMENT_LINE if diff > 0 else NEGATIVE_ADJUSTMENT_LINE,
            "description": "",
            "amount": diff,
        })
        if diff < 0 or (rcv and diff > rcv * 0.25):
            warnings.append(
                f"The rooms come to ${rooms_total:,.2f} but the estimate's RCV is ${rcv:,.2f}; "
                "check the room amounts against the PDF."
            )
    elif lines and abs(diff) >= 0.005:
        # Cents of rounding go on the last line
        lines[-1]["amount"] = round(lines[-1]["amount"] + diff, 2)

    # No figures at all: nothing is listed as paid
    acv = amounts["acv"] if amounts["acv"] is not None else 0.0
    deductible = amounts["deductible"] or 0.0
    prior = amounts["prior_payments"] or 0.0
    payments = [
        {"label": "Deductible", "amount": round(deductible, 2)},
        {"label": "Prior payments", "amount": round(prior, 2)},
        {"label": "ACV payment", "amount": round(acv - deductible - prior, 2)},
    ]
    payments = [p for p in payments if p["amount"] >= 0.005]
    total = round(sum(line["amount"] for line in lines), 2)
    paid = round(sum(p["amount"] for p in payments), 2)
    return {
        "lines": lines,
        "total": total,
        "payments": payments,
        "balance_due": round(total - paid, 2),
        "warnings": warnings,
    }


def _approved_name(row: Dict[str, Any]) -> str:
    """The bid items of a row of the supplement's comparison, as the insurer
    reads them (Cabinet, Bathroom - Hall bath)"""
    names = []
    for bid in row["items"]:
        kind, title = bid.get("estimate_type"), (bid.get("title") or "").strip()
        if kind == "xactimate":
            names.append(APPROVED_ESTIMATE_LINE)
        elif not kind or kind == "other" or kind in title.lower():
            names.append(title or "Approved work")
        else:
            label = kind.replace("_", " ").title()
            names.append(f"{label} - {title}" if title else label)
    return ", ".join(dict.fromkeys(names))


def approved_plan(rows: List[Dict[str, Any]], final_amount: float, deductible: float) -> Dict[str, Any]:
    """What the invoice says when it is made from the amounts a supplement was
    approved at (supplement/results.py), as invoice_plan does from an
    estimate's PDF: a line per approved bid item, or per figure several were
    approved in, up to the final approved amount."""
    lines = [
        {"name": _approved_name(r), "description": "", "amount": round(r["approved_amount"], 2)}
        for r in rows if r["approved_amount"]
    ]
    warnings = []
    diff = round(final_amount - sum(line["amount"] for line in lines), 2)
    if abs(diff) >= 0.005:
        lines.append({
            "name": OTHER_APPROVED_LINE if diff > 0 else NEGATIVE_APPROVED_LINE,
            "description": "", "amount": diff,
        })
        if len(lines) > 1:
            warnings.append(
                f"The approved items come to ${final_amount - diff:,.2f} but the final approved amount "
                f"is ${final_amount:,.2f}; the difference is a line of its own."
            )
    payments = [{"label": "Deductible", "amount": round(deductible, 2)}] if deductible >= 0.005 else []
    warnings.append(
        "Insurance payments already received aren't listed. Add them on the Invoices page after "
        "making the invoice."
    )
    return {
        "lines": lines, "total": round(final_amount, 2), "payments": payments,
        "balance_due": round(final_amount - sum(p["amount"] for p in payments), 2),
        "warnings": warnings,
    }


def invoice_source(db, service, project_id: str, negotiation_id: Optional[str],
                   supplement_id: Optional[str] = None) -> Tuple[Any, Dict[str, Any], Dict[str, Any]]:
    """(project, plan, source {label, ...}) for an invoice made from a revision
    of the carrier's estimate, or from what a supplement was approved at.

    Raises LookupError when it isn't on the project's claim."""
    if not supplement_id:
        project, neg, file_rec, parsed = service._read_estimate(db, project_id, negotiation_id)
        return project, invoice_plan(parsed, neg), {
            "negotiation_id": str(neg.id),
            "label": service._estimate_label(neg),
            "document_name": neg.document_name or file_rec.original_name,
        }

    from app.domains.client.models import Claim
    from app.domains.rebuild.models import RebuildProject
    from app.domains.supplement.results import load, review

    project = db.query(RebuildProject).filter(RebuildProject.id == str(project_id)).first()
    if not project:
        raise LookupError("Project not found")
    supplement, items, results = load(db, [str(supplement_id)]).get(str(supplement_id), (None, [], []))
    if supplement is None or str(supplement.claim_id) != str(project.claim_id):
        raise LookupError("That supplement is not on this project's claim")
    if not supplement.final_approved_amount:
        raise LookupError("This supplement has no final approved amount yet")
    claim = db.query(Claim).filter(Claim.id == project.claim_id).first()
    plan = approved_plan(
        review(supplement, items, results)["rows"], float(supplement.final_approved_amount),
        float(getattr(claim, "insurance_deductible", None) or 0),
    )
    return project, plan, {"supplement_id": str(supplement.id), "label": "the approved supplement"}


def _completion_datetime(day: date) -> datetime:
    return datetime.combine(day, time(12, 0), tzinfo=timezone.utc)


def _issuing_company_id(db, project) -> Optional[str]:
    """The claim's reconstruction company, else the contractor's company"""
    from app.domains.contract.models import ClaimCompany

    row = db.query(ClaimCompany.company_id).filter(
        ClaimCompany.claim_id == project.claim_id,
        ClaimCompany.role == "reconstruction",
    ).first()
    if row and row[0]:
        return str(row[0])
    contractor = getattr(project, "contractor", None)
    if contractor is not None and contractor.company_id:
        return str(contractor.company_id)
    return None


def _pdf_service():
    from app.common.services.pdf_service import get_pdf_service

    service = get_pdf_service()
    if not service:
        raise RuntimeError("PDF service not available")
    return service


def _print_mark(pdf_data: Dict[str, Any]) -> bytes:
    """What a printed invoice's PDF ends with: a comment (PDF viewers skip it)
    naming what it was printed from, so a stored PDF tells whether printing
    the invoice now would come out the same. It is made from the invoice's
    HTML, so a change to the company or the template counts too."""
    # A copy: rendering fills in defaults
    html = _pdf_service().generate_invoice_html(copy.deepcopy(pdf_data))
    return b"\n%invoice-print:" + hashlib.sha256(html.encode("utf-8")).hexdigest().encode("ascii") + b"\n"


def _print_invoice(pdf_data: Dict[str, Any], mark: bytes) -> bytes:
    import os
    import tempfile

    fd, path = tempfile.mkstemp(suffix=".pdf", prefix="rebuild_invoice_")
    os.close(fd)
    try:
        out = _pdf_service().generate_invoice_pdf(copy.deepcopy(pdf_data), path)
        with open(out, "rb") as f:
            return f.read() + mark
    finally:
        for p in {path}:
            try:
                os.unlink(p)
            except OSError:
                pass


def render_invoice_pdf(db, invoice_id: str) -> bytes:
    """The invoice's PDF as the Invoices page prints it"""
    from app.domains.invoice.pdf_data import invoice_pdf_data
    from app.domains.invoice.repository import get_invoice_repository

    invoice = get_invoice_repository(db).get_with_items(str(invoice_id))
    if not invoice:
        raise LookupError("Invoice not found")
    pdf_data = invoice_pdf_data(invoice)
    return _print_invoice(pdf_data, _print_mark(pdf_data))


def store_invoice_pdf(project_id: str, address: str, invoice_number: str, pdf: bytes) -> Tuple[str, str]:
    """(file_url, file_name) of the invoice PDF stored with the project's documents"""
    from app.common.utils.storage_helpers import upload_bytes_to_storage
    from app.domains.rebuild.service import RebuildService

    title = f"Invoice {invoice_number}".strip()
    file_name = RebuildService._photo_pdf_file_name(address, title)
    storage_name = RebuildService._photo_pdf_file_name(
        *(t.encode("ascii", "ignore").decode("ascii") for t in (address, title)))
    info = upload_bytes_to_storage(
        file_bytes=pdf, filename=storage_name, context="rebuild",
        context_id=str(project_id), category="docs",
        # Printed again, it takes the place of the one before
        replace=True,
    )
    return info["file_url"], file_name


def create_invoice_from_estimate(db, service, project_id: str, negotiation_id: Optional[str],
                                 completion_date: date, staff: Any,
                                 supplement_id: Optional[str] = None) -> Dict[str, Any]:
    """Make the invoice from the estimate, or from the amounts the supplement
    was approved at, keep its PDF as the project's Invoice completion
    document and the completion date on the project. Returns the document.

    Raises LookupError (no estimate), ValueError (nothing to bill, no company
    to issue it)."""
    from app.domains.client.models import Claim
    from app.domains.invoice import api as invoice_api
    from app.domains.invoice.models import Invoice
    from app.domains.invoice.schemas import (
        ClientInfo, InsuranceInfo, InvoiceCreate, InvoiceItemCreate, InvoiceSection, PaymentRecord,
    )
    from app.domains.invoice.service import InvoiceService
    from app.domains.rebuild.models import RebuildCompletionDoc

    project, plan, source = invoice_source(db, service, project_id, negotiation_id, supplement_id)
    if not plan["lines"] or plan["total"] <= 0:
        raise ValueError(
            "No amounts could be read from this estimate's PDF, so there is nothing to bill. "
            "Make the invoice on the Invoices page instead."
        )
    company_id = _issuing_company_id(db, project)
    if not company_id:
        raise ValueError(
            "Nobody to issue the invoice: put the reconstruction company on the claim, "
            "or a contractor linked to a company on the project."
        )

    claim = db.query(Claim).filter(Claim.id == project.claim_id).first()
    label = source["label"]
    number = InvoiceService(service.database).generate_invoice_number(company_id).get("invoice_number")
    # The invoice says no more than its lines (owner, 2026-11-25): no note,
    # and a section the invoice prints without a heading ("Items")
    section = "Items"

    data = InvoiceCreate(
        invoice_number=number,
        date=completion_date.isoformat(),
        due_date=(completion_date + timedelta(days=DUE_DAYS)).isoformat(),
        status="pending",
        company_id=company_id,
        client=ClientInfo(),
        client_id=claim.client_id if claim else None,
        # Kept on the invoice but not printed (owner, 2026-11-25); the
        # Invoices page can show it on one
        show_insurance=False,
        insurance=InsuranceInfo(
            company=getattr(claim, "insurance_company", None),
            policy_number=getattr(claim, "insurance_policy_number", None),
            claim_number=getattr(claim, "claim_number", None),
            deductible=next((p["amount"] for p in plan["payments"] if p["label"] == "Deductible"), None),
        ),
        tax_method="percentage",
        tax_rate=0,
        items=[
            InvoiceItemCreate(
                # The invoice prints the description: the room (or rooms), then the scope
                name=textwrap.shorten(line["name"], ITEM_NAME_MAX, placeholder="..."),
                description=f"{line['name']}: {line['description']}" if line["description"] else line["name"],
                quantity=1, unit="LS",
                rate=line["amount"], taxable=False, primary_group=section, sort_order=i,
            )
            for i, line in enumerate(plan["lines"])
        ],
        sections=[InvoiceSection(id="reconstruction", title=section, showSubtotal=False, taxable=False)],
        payments=[
            # Received before the invoice; when isn't on the estimate
            PaymentRecord(amount=p["amount"], date=None, reference=p["label"], label=p["label"])
            for p in plan["payments"]
        ],
        show_payment_dates=False,
    )
    created = invoice_api.create_invoice(data, db=db, current_staff=staff)
    invoice_id = str(created.id)
    # The invoice is the claim's (Invoices lists it on the claim)
    db.query(Invoice).filter(Invoice.id == invoice_id).update({"claim_id": project.claim_id})
    db.flush()

    address = service._photo_pdf_address(db, project)
    pdf = render_invoice_pdf(db, invoice_id)
    file_url, file_name = store_invoice_pdf(project_id, address, created.invoice_number, pdf)

    doc = RebuildCompletionDoc(
        project_id=project.id,
        doc_type="invoice",
        title=f"Invoice {created.invoice_number}",
        description=f"From {label}. Total ${plan['total']:,.2f}, balance due ${plan['balance_due']:,.2f}.",
        file_url=file_url,
        file_name=file_name,
        mime_type="application/pdf",
        status="final",
        invoice_id=invoice_id,
        created_by_id=getattr(staff, "id", None),
    )
    db.add(doc)
    project.actual_completion = _completion_datetime(completion_date)
    project.final_invoice_amount = plan["total"]
    db.flush()
    logger.info(f"Rebuild project {project_id}: invoice {created.invoice_number} made from {label}")
    return doc


def _keep_invoice_pdf(db, doc, invoice_number: str, pdf: bytes) -> None:
    """Store the PDF as the document's file, under the invoice's number"""
    from app.domains.rebuild.models import RebuildProject
    from app.domains.rebuild.service import RebuildService

    project = db.query(RebuildProject).filter(RebuildProject.id == doc.project_id).first()
    address = RebuildService._photo_pdf_address(db, project)
    doc.file_url, doc.file_name = store_invoice_pdf(str(project.id), address, invoice_number, pdf)
    doc.title = f"Invoice {invoice_number}"
    db.flush()


def current_invoice_pdf(doc_id: str) -> Optional[Tuple[bytes, str]]:
    """(PDF, file name) of the document's invoice as the invoice is now: the
    stored PDF while it would print the same, else printed again and kept as
    the document's file. None when the document isn't the PDF of an invoice,
    or its invoice was deleted: its stored file is then all there is.

    Raises when the invoice can't be printed. Don't fall back on the stored
    PDF then: it is the invoice from before it was edited."""
    from app.core.database_factory import get_database
    from app.domains.invoice.models import Invoice
    from app.domains.invoice.pdf_data import invoice_pdf_data
    from app.domains.invoice.repository import get_invoice_repository
    from app.domains.rebuild.models import RebuildCompletionDoc
    from app.domains.storage.factory import StorageFactory

    database = get_database()
    session = database.get_readonly_session()
    try:
        doc = session.query(RebuildCompletionDoc).filter(RebuildCompletionDoc.id == str(doc_id)).first()
        if doc is None or not doc.invoice_id:
            return None
        if not session.query(Invoice.id).filter(Invoice.id == str(doc.invoice_id)).first():
            return None
        pdf_data = invoice_pdf_data(get_invoice_repository(session).get_with_items(str(doc.invoice_id)))
        file_url, file_name = doc.file_url, doc.file_name
    finally:
        # Storage and printing can take a while; don't sit on a connection meanwhile
        session.close()

    mark = _print_mark(pdf_data)
    if file_url:
        try:
            stored = StorageFactory.get_instance().download(file_url)
            if stored.endswith(mark):
                return stored, file_name or "invoice.pdf"
        except Exception as e:
            logger.warning(f"Invoice PDF of rebuild doc {doc_id} could not be read, printing it again: {e}")

    pdf = _print_invoice(pdf_data, mark)
    session = database.get_session()
    try:
        doc = session.query(RebuildCompletionDoc).filter(RebuildCompletionDoc.id == str(doc_id)).first()
        if doc is not None:
            _keep_invoice_pdf(session, doc, pdf_data["invoice_number"], pdf)
            file_name = doc.file_name
            session.commit()
            logger.info(f"Rebuild doc {doc_id}: invoice {pdf_data['invoice_number']} printed again as it is now")
    except Exception as e:
        # The PDF is right all the same; the next read prints and stores it again
        session.rollback()
        logger.warning(f"Invoice PDF of rebuild doc {doc_id} could not be stored: {e}")
    finally:
        session.close()
    return pdf, file_name or "invoice.pdf"


def sync_final_invoice_amount(db, invoice_id: str, total: Any) -> None:
    """Put the saved invoice's total on its rebuild project as the final
    invoice amount, over one typed in (owner, 2026-11-30). With more than one
    invoice made on the project, only the newest is its final invoice."""
    from app.domains.invoice.models import Invoice
    from app.domains.rebuild.models import RebuildCompletionDoc, RebuildProject

    docs = db.query(RebuildCompletionDoc).filter(RebuildCompletionDoc.invoice_id == str(invoice_id)).all()
    for project_id in {str(d.project_id) for d in docs}:
        newest = db.query(RebuildCompletionDoc.invoice_id).join(
            Invoice, Invoice.id == RebuildCompletionDoc.invoice_id,
        ).filter(
            RebuildCompletionDoc.project_id == project_id,
        ).order_by(RebuildCompletionDoc.created_at.desc()).first()
        if newest and str(newest[0]) == str(invoice_id):
            project = db.query(RebuildProject).filter(RebuildProject.id == project_id).first()
            project.final_invoice_amount = total
    db.flush()


def refresh_invoice_pdf(db, doc) -> None:
    """Print the document's invoice again, as it is now, over the document's PDF"""
    from app.domains.invoice.models import Invoice

    if not doc.invoice_id:
        raise ValueError("This document wasn't made from an invoice")
    invoice = db.query(Invoice).filter(Invoice.id == doc.invoice_id).first()
    if not invoice:
        raise LookupError("Its invoice has been deleted")
    _keep_invoice_pdf(db, doc, invoice.invoice_number, render_invoice_pdf(db, str(invoice.id)))
