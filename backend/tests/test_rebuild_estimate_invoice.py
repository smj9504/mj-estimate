"""A Rebuild project's invoice made from the carrier's estimate
(rebuild/estimate_invoice.py): one line per room at its RCV, the deductible,
prior payments and ACV payment as payments received, dated the day the work
was completed."""
import sqlite3
import sys
import uuid
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.rebuild.estimate_invoice import (  # noqa: E402
    ADJUSTMENT_LINE, billed_areas, invoice_plan, line_amount,
)
from app.domains.rebuild.scope_summary import join_closets, summarize_estimate  # noqa: E402

SUMMARY = "\n".join([
    "Summary for Dwelling",
    "Line Item Total 2,300.00",
    "Overhead 100.00",
    "Profit 100.00",
    "Replacement Cost Value $2,500.00",
    "Less Depreciation (500.00)",
    "Actual Cash Value $2,000.00",
    "Less Deductible (1,000.00)",
    "Less Prior Payments (300.00)",
    "Net Claim $700.00",
])


def item(desc, rcv):
    return {"description": desc, "rcv": rcv}


def estimate(page_texts=(SUMMARY,)):
    return {
        "standalone_sections": [],
        "levels": [{"name": "Main Level", "rooms": [
            {"name": "Kitchen", "line_items": [
                item("R&R Cabinetry - lower (base) units", 1200.00),
                item("Detach & Reset Countertop - flat laid plastic laminate", 300.00),
                item("Air mover (per 24 hour period)", 90.00),
            ]},
            {"name": "Family Room", "line_items": [item("R&R Carpet", 500.00)]},
            {"name": "Subroom: Closet (1)", "line_items": [item("R&R Carpet", 100.00)]},
        ]}],
        "appendix_sections": [
            {"name": "Debris Removal", "line_items": [item("Haul debris - per pickup truck load", 150.00)]},
            {"name": "Labor Minimums Applied", "line_items": [item("Drywall labor minimum", 250.00)]},
        ],
        "_page_texts": list(page_texts),
    }


def test_a_line_is_priced_at_its_rcv_else_quantity_times_price():
    assert line_amount({"rcv": 12.5}) == 12.5
    assert line_amount({"quantity": 10, "unit_price": 2.0, "tax": 1.0, "op": 3.0}) == 24.0


def test_one_line_per_room_with_its_scope_and_rcv():
    lines = billed_areas(estimate())
    assert lines == [
        {"name": "Kitchen", "description": "Replace cabinets, D&R countertop", "amount": 1500.00},
        # The closet (a subroom) with its room; drying equipment left out
        {"name": "Family Room", "description": "Replace carpet", "amount": 600.00},
        # Debris is billed though the scope doesn't list it; labor minimums
        # applied are a listing of lines already in the rooms
        {"name": "Debris Removal", "description": "", "amount": 150.00},
    ]


def room(name, *items):
    return {"name": name, "line_items": list(items)}


def vinyl(rcv):
    return item("R&R Vinyl floor covering (sheet goods)", rcv)


def test_rooms_with_the_same_work_are_one_line():
    lines = billed_areas({
        "levels": [{"name": "Main Level", "rooms": [
            room("Left Bedroom", vinyl(1000.25)),
            room("Kitchen", item("R&R Cabinetry - lower (base) units", 1200.00)),
            room("Office", vinyl(200.50)),
            # More than the floor: a line of its own
            room("Den", vinyl(400.00), item("R&R 1/2 inch drywall - hung, taped, ready for paint", 300.00)),
            room("Right Bedroom", vinyl(300.10)),
        ]}],
        # No scope to share: each stays as it is
        "appendix_sections": [
            {"name": "Debris Removal", "line_items": [item("Haul debris - per pickup truck load", 150.00)]},
            {"name": "Cleaning", "line_items": [item("Final cleaning - construction - Residential", 90.00)]},
        ],
    })
    assert [(line["name"], line["amount"]) for line in lines] == [
        # Where the first of them is, at what they come to together
        ("Left Bedroom, Office, Right Bedroom", 1500.85),
        ("Kitchen", 1200.00),
        ("Den", 700.00),
        ("Debris Removal", 150.00),
        ("Cleaning", 90.00),
    ]
    assert lines[0]["description"] == "Replace vinyl flooring"


def test_a_closet_is_part_of_its_bedroom():
    drywall = "R&R 1/2 inch drywall - hung, taped, ready for paint"
    parsed = {"levels": [{"name": "Main Level", "rooms": [
        room("Left Bedroom Two", vinyl(1000.00)),
        # Before its bedroom in the estimate
        room("Right Bedroom Closet", vinyl(200.00)),
        room("Left Bedroom Two Closet", vinyl(300.00)),
        room("Hallway", vinyl(400.00)),
        room("Right Bedroom", vinyl(500.00)),
        # Other work than its bedroom's: the two read as one room's
        room("Primary Bedroom Closet 2", item(drywall, 50.00)),
        room("Primary Bedroom", vinyl(600.00)),
    ]}]}
    assert billed_areas(parsed) == [
        {"name": "Left Bedroom Two, Hallway, Right Bedroom", "description": "Replace vinyl flooring",
         "amount": 2400.00},
        {"name": "Primary Bedroom", "description": "Replace drywall, Replace vinyl flooring", "amount": 650.00},
    ]
    # The scope of work says the same
    assert summarize_estimate(parsed)["text"] == (
        "Left Bedroom Two, Hallway, Right Bedroom\nReplace vinyl flooring\n\n"
        "Primary Bedroom\nReplace drywall, Replace vinyl flooring"
    )


def test_a_closet_joins_its_bedroom_in_an_estimate_without_levels():
    parsed = {"standalone_sections": [room("Bedroom 2 Closet", vinyl(100.00)), room("Bedroom 2", vinyl(200.00))]}
    assert billed_areas(parsed) == [
        {"name": "Bedroom 2", "description": "Replace vinyl flooring", "amount": 300.00}]
    assert summarize_estimate(parsed)["text"] == "Bedroom 2\nReplace vinyl flooring"


def joined(*names):
    """The room each closet's line ends up in: {room: [lines' rooms]}"""
    areas = [("Main Level", n, [item(n, 1.0)]) for n in names]
    return {name: [li["description"] for li in items] for _, name, items in join_closets(areas)}


@pytest.mark.parametrize("closet, bedroom", [
    ("Bedroom 2 Closet 1", "Bedroom 2"),
    ("Bedroom 2 closet", "Bedroom2"),
    ("Bed 2 Closet", "Bedroom 2"),
    ("Closet Bedroom 2", "Bedroom 2"),
    ("Bedroom 5 walkin closet", "Bedroom 5"),
    ("Bedroom Two Walk-in Closet", "Bedroom 2"),
    ("Master Closet", "Master Bedroom"),
    ("Master Closet 2", "Master Bedroom"),
    ("Mstr Closet", "Master Bedroom"),
    ("MBR Closet", "Master Bedroom"),
    ("Primary Closet", "Master Bedroom"),
    ("Master Suite Closet", "Master Suite"),
    ("Guest Room Closet", "Guest Room"),
    ("Son's Room Closet", "Son's Room"),
    # The only bedroom it can be
    ("Bedroom Closet 2", "Bedroom"),
])
def test_closets_are_matched_however_they_are_written(closet, bedroom):
    assert joined(closet, "Kitchen", "Front Bedroom", bedroom) == {
        "Kitchen": ["Kitchen"], "Front Bedroom": ["Front Bedroom"], bedroom: [bedroom, closet],
    }


@pytest.mark.parametrize("names", [
    # Not a bedroom's
    ("Hallway Closet", "Hallway", "Bedroom"),
    ("Linen Closet", "Closet", "Closet 2", "Bedroom", "Bedroom 2"),
    ("Master Bathroom Closet", "Master Bathroom", "Master Bedroom"),
    # A room named for both
    ("Bedroom & Closet", "Bedroom"),
    # Its bedroom isn't in the estimate
    ("Bedroom 3 Closet", "Bedroom", "Bedroom 1"),
    ("Master Bedroom Closet", "Master Bathroom"),
    # Bedroom's second closet, or Bedroom 2's: can't tell
    ("Bedroom Closet 2", "Bedroom", "Bedroom 2"),
    ("Bedroom Closet", "Bedroom", "Bedroom"),
])
def test_other_closets_stay_rooms_of_their_own(names):
    areas = [("Main Level", n, [item(n, 1.0)]) for n in names]
    assert join_closets(areas) == areas


def test_a_closet_goes_with_the_bedroom_on_its_level_that_has_work():
    def names(*areas):
        return [(level, name, len(items)) for level, name, items in join_closets(list(areas))]
    line = [item("x", 1.0)]
    assert names(("Main Level", "Bedroom", line), ("Level 2", "Bedroom", line), ("Level 2", "Bedroom Closet", line)) == [
        ("Main Level", "Bedroom", 1), ("Level 2", "Bedroom", 2)]
    assert names(("Main Level", "Bedroom", line), ("Level 2", "Bedroom Closet", line)) == [
        ("Main Level", "Bedroom", 1), ("Level 2", "Bedroom Closet", 1)]
    # Nothing was done in the bedroom: the invoice doesn't say it was
    assert names(("Main Level", "Bedroom", []), ("Main Level", "Bedroom Closet", line)) == [
        ("Main Level", "Bedroom", 0), ("Main Level", "Bedroom Closet", 1)]
    # Nor when only its contents were moved
    moved = [item("Contents - move out then reset", 60.0)]
    assert names(("Main Level", "Bedroom", moved), ("Main Level", "Bedroom Closet", line)) == [
        ("Main Level", "Bedroom", 1), ("Main Level", "Bedroom Closet", 1)]


def test_rooms_on_different_levels_share_a_line_and_the_same_name_says_its_level():
    lines = billed_areas({"levels": [
        {"name": "Main Level", "rooms": [room("Hallway", vinyl(100.10)), room("Bedroom", vinyl(200.20))]},
        {"name": "Level 2", "rooms": [room("Hallway", vinyl(300.30))]},
    ]})
    assert lines == [{
        "name": "Hallway (Main Level), Bedroom, Hallway (Level 2)",
        "description": "Replace vinyl flooring", "amount": 600.60,
    }]


def test_the_total_is_the_rcv_and_the_acv_is_received_as_payments():
    plan = invoice_plan(estimate())
    # The rooms come to 2,250; O&P on the summary is the rest of the RCV
    assert plan["lines"][-1] == {"name": ADJUSTMENT_LINE, "description": "", "amount": 250.00}
    assert plan["total"] == 2500.00
    assert plan["payments"] == [
        {"label": "Deductible", "amount": 1000.00},
        {"label": "Prior payments", "amount": 300.00},
        {"label": "ACV payment", "amount": 700.00},
    ]
    # What the carrier still owes: the depreciation
    assert plan["balance_due"] == 500.00
    assert plan["warnings"] == []


def test_without_a_summary_the_revisions_saved_figures_are_used():
    neg = SimpleNamespace(rcv_amount=2250.0, acv_amount=1800.0, deductible=500.0)
    plan = invoice_plan(estimate(page_texts=("",)), neg)
    assert plan["total"] == 2250.00
    assert plan["payments"] == [{"label": "Deductible", "amount": 500.00}, {"label": "ACV payment", "amount": 1300.00}]
    assert plan["balance_due"] == 450.00
    assert plan["warnings"]


def test_without_any_figures_the_lines_are_the_total_and_nothing_is_paid():
    plan = invoice_plan(estimate(page_texts=("",)))
    assert plan["total"] == 2250.00
    assert plan["payments"] == []
    assert plan["balance_due"] == 2250.00
    assert "couldn't be read" in plan["warnings"][0]


# ---------------------------------------------------------------------------
# Made on a project: a real invoice, its PDF as the Invoice completion doc
# ---------------------------------------------------------------------------

def _end_to_end_imports():
    import sqlalchemy as sa
    from sqlalchemy.dialects.postgresql import JSONB
    from sqlalchemy.dialects.sqlite import base as sqlite_base
    from sqlalchemy.ext.compiler import compiles

    import app.main  # noqa: F401  registers every model
    return sa, JSONB, sqlite_base, compiles


@pytest.fixture
def env(tmp_path, monkeypatch):
    from datetime import datetime

    sa, JSONB, sqlite_base, compiles = _end_to_end_imports()
    from app.core import database_factory
    from app.core.database_factory import Base, SQLiteDatabase
    from app.domains.client.models import Claim, ClaimNegotiation, Client
    from app.domains.company.models import Company
    from app.domains.contract.models import ClaimCompany
    from app.domains.file.models import File as FileRecord
    from app.domains.insurance_extraction.service import InsuranceExtractionService
    from app.domains.invoice.models import Invoice, InvoiceItem, InvoiceRevision
    from app.domains.invoice.service import InvoiceService
    from app.domains.rebuild import api as rebuild_api
    from app.domains.rebuild.models import RebuildCompletionDoc, RebuildContractor, RebuildProject
    from app.domains.rebuild.service import RebuildService
    from app.domains.staff.models import Staff, StaffRole

    @compiles(JSONB, 'sqlite')
    def _jsonb(type_, compiler, **kw):
        return 'JSON'

    sqlite3.register_adapter(uuid.UUID, str)
    real = sqlite_base.DATETIME.bind_processor

    def bind_processor(self, dialect):
        process = real(self, dialect)

        def parse_then_process(value):
            if isinstance(value, str):
                value = datetime.fromisoformat(value.replace('Z', '+00:00'))
            return process(value)
        return parse_then_process
    monkeypatch.setattr(sqlite_base.DATETIME, 'bind_processor', bind_processor)

    database = SQLiteDatabase(f"sqlite:///{tmp_path / 'test.db'}")
    sa.event.listen(database.engine, 'connect', lambda conn, _: conn.execute('PRAGMA foreign_keys=OFF'))
    tables = [Staff, Company, ClaimCompany, Client, Claim, ClaimNegotiation, FileRecord, Invoice, InvoiceItem,
              InvoiceRevision, RebuildContractor, RebuildProject, RebuildCompletionDoc]
    Base.metadata.create_all(database.engine, tables=[m.__table__ for m in tables])
    monkeypatch.setattr(database_factory, 'get_database', lambda: database)
    monkeypatch.setattr(rebuild_api, '_get_service', lambda: RebuildService(database=database))
    monkeypatch.setattr(rebuild_api, '_require_project', lambda *a: None)
    monkeypatch.setattr(rebuild_api, '_require_doc', lambda *a: None)
    monkeypatch.setattr(InsuranceExtractionService, '_resolve_pdf_path', lambda self, url, provider=None: (url, None))
    monkeypatch.setattr(InvoiceService, 'generate_invoice_number', lambda self, company_id=None: {'invoice_number': 'MJ-2026-0042'})
    stored = {}

    def fake_upload(file_bytes, filename, **kw):
        stored['pdf'], stored['filename'] = file_bytes, filename
        return {'file_url': f'local/{filename}'}
    monkeypatch.setattr('app.common.utils.storage_helpers.upload_bytes_to_storage', fake_upload)

    s = database.get_session()
    boss = Staff(staff_number='BOSS', first_name='Boss', last_name='Tester', email='boss@example.com',
                 role=StaffRole.super_admin, hire_date=datetime(2026, 1, 1), username='boss',
                 is_active=True, can_login=True)
    company = Company(name='MJ Rebuild', company_type='contractor', address='1 Main St', city='Fairfax',
                      state='VA', zipcode='22030')
    client = Client(display_name='Pat Homeowner', owners=[], address='12 Oak St', city='Fairfax',
                    state='VA', zipcode='22030')
    for row in [boss, company, client]:
        s.add(row)
    s.flush()
    claim = Claim(client_id=client.id, claim_number='CLM-0042', insurance_company='State Farm',
                  insurance_policy_number='POL-7')
    s.add(claim)
    s.flush()
    s.add(ClaimCompany(claim_id=claim.id, company_id=company.id, role='reconstruction'))
    project = RebuildProject(claim_id=claim.id, title='Rebuild - 12 Oak St', status='completed',
                             property_address='12 Oak St, Fairfax, VA 22030')
    s.add(project)
    s.commit()
    env = SimpleNamespace(db=s, project=project, claim=claim, boss=boss, company=company,
                          stored=stored, tmp=tmp_path, api=rebuild_api)
    yield env
    s.close()


def add_estimate_pdf(env, rev=3):
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen import canvas

    from app.domains.client.models import ClaimNegotiation
    from app.domains.file.models import File as FileRecord

    header = "DESCRIPTION QUANTITY UNIT PRICE TAX O&P RCV DEPREC. ACV"
    lines = [
        "Insured: Pat Homeowner", "Claim Number: CLM-0042", "",
        "Main Level", "Kitchen Height: 8'", header,
        "1. R&R Cabinetry - lower (base) units 12.00 LF 90.00 20.00 100.00 1,200.00 0.00 1,200.00",
        "2. Detach & Reset Countertop - flat laid plastic laminate 20.00 SF 12.00 10.00 50.00 300.00 0.00 300.00",
        "Totals: Kitchen 30.00 150.00 1,500.00 0.00 1,500.00",
        "Family Room Height: 8'", header,
        "3. R&R Carpet 40.00 SF 13.00 20.00 60.00 600.00 0.00 600.00",
        "Totals: Family Room 20.00 60.00 600.00 0.00 600.00",
        "", *SUMMARY.replace("2,500.00", "2,350.00").replace("2,300.00", "2,100.00").split("\n"),
    ]
    path = env.tmp / f"estimate-rev{rev}.pdf"
    c = canvas.Canvas(str(path), pagesize=letter)
    y = 750
    for ln in lines:
        c.setFont("Helvetica", 8)
        c.drawString(30, y, ln)
        y -= 14
    c.save()
    rec = FileRecord(id=str(uuid.uuid4()), filename=path.name, original_name=path.name,
                     content_type='application/pdf', size=path.stat().st_size, context='negotiation',
                     context_id=str(env.claim.id), category='insurance_estimate', url=str(path),
                     storage_provider='local', is_active=True)
    neg = ClaimNegotiation(id=uuid.uuid4(), claim_id=env.claim.id, revision_number=rev,
                           revision_type='supplement', estimate_category='reconstruction',
                           document_url=rec.id, document_name=rec.original_name)
    for row in [rec, neg]:
        env.db.add(row)
    env.db.commit()
    return neg


def test_the_preview_says_what_the_invoice_will(env):
    from app.domains.rebuild.schemas import RebuildInvoiceRequest

    add_estimate_pdf(env)
    plan = env.api.preview_invoice_from_estimate(
        project_id=str(env.project.id), data=RebuildInvoiceRequest(), db=env.db, current_staff=env.boss)
    assert [(line["name"], line["amount"]) for line in plan["lines"]] == [
        ("Kitchen", 1500.00), ("Family Room", 600.00), (ADJUSTMENT_LINE, 250.00),
    ]
    assert plan["total"] == 2350.00
    assert plan["balance_due"] == 350.00
    assert plan["source"]["label"] == "Rev #3 · Supplement · Reconstruction"


def test_the_invoice_is_made_dated_the_completion_day_and_kept_as_its_pdf(env):
    from app.domains.invoice.models import Invoice, InvoiceItem
    from app.domains.rebuild.models import RebuildCompletionDoc
    from app.domains.rebuild.schemas import RebuildInvoiceRequest

    add_estimate_pdf(env)
    doc = env.api.create_invoice_from_estimate(
        project_id=str(env.project.id),
        data=RebuildInvoiceRequest(completion_date=date(2026, 11, 20)),
        db=env.db, current_staff=env.boss,
    )
    env.db.commit()

    assert doc.doc_type == "invoice"
    assert doc.title == "Invoice MJ-2026-0042"
    # No note and no section heading: the invoice says no more than its lines
    import fitz
    text = "".join(page.get_text() for page in fitz.open(stream=env.stored["pdf"], filetype="pdf"))
    assert "Kitchen: Replace cabinets" in text
    assert "insurance estimate" not in text.lower()
    assert "Rev #3" not in text
    # The insurance details are kept on the invoice, not printed
    assert "Insurance Information" not in text
    assert "State Farm" not in text
    assert doc.status == "final"
    assert env.stored["pdf"].startswith(b"%PDF")
    assert env.stored["filename"] == "12 Oak St, Fairfax, VA 22030 - Invoice MJ-2026-0042.pdf"

    invoice = env.db.query(Invoice).filter(Invoice.id == str(doc.invoice_id)).one()
    assert invoice.invoice_date.date() == date(2026, 11, 20)
    # Due two weeks after the work was completed
    assert invoice.due_date.date() == date(2026, 12, 4)
    assert str(invoice.claim_id) == str(env.claim.id)
    assert str(invoice.company_id) == str(env.company.id)
    assert invoice.notes is None
    assert invoice.show_insurance is False
    assert invoice.insurance_company == "State Farm"
    assert invoice.insurance_claim_number == "CLM-0042"
    assert float(invoice.total_amount) == 2350.00
    assert [(p["reference"], p["amount"]) for p in invoice.payments] == [
        ("Deductible", 1000.00), ("Prior payments", 300.00), ("ACV payment", 700.00),
    ]
    assert float(invoice.balance_due) == 350.00
    items = env.db.query(InvoiceItem).filter(InvoiceItem.invoice_id == invoice.id).order_by(InvoiceItem.order_index).all()
    assert [(i.name, i.description, float(i.amount)) for i in items] == [
        ("Kitchen", "Kitchen: Replace cabinets, D&R countertop", 1500.00),
        ("Family Room", "Family Room: Replace carpet", 600.00),
        (ADJUSTMENT_LINE, ADJUSTMENT_LINE, 250.00),
    ]
    # The invoice calls each payment what it is
    assert [p["label"] for p in invoice.payments] == ["Deductible", "Prior payments", "ACV payment"]

    env.db.refresh(env.project)
    assert env.project.actual_completion.date() == date(2026, 11, 20)
    assert float(env.project.final_invoice_amount) == 2350.00
    assert env.db.query(RebuildCompletionDoc).count() == 1


def test_many_rooms_on_one_line_fit_the_items_name_and_all_print(env, monkeypatch):
    import fitz

    from app.domains.invoice.models import InvoiceItem
    from app.domains.rebuild.schemas import RebuildInvoiceRequest
    from app.domains.rebuild.service import RebuildService

    add_estimate_pdf(env)
    names = [f"Upper Bedroom Closet Number {n}" for n in range(1, 13)]
    read = RebuildService._read_estimate

    def many_rooms(self, *args):
        project, neg, rec, _ = read(self, *args)
        rooms = [room(n, vinyl(100.00)) for n in names]
        return project, neg, rec, {"levels": [{"name": "Main Level", "rooms": rooms}]}
    monkeypatch.setattr(RebuildService, '_read_estimate', many_rooms)

    doc = env.api.create_invoice_from_estimate(
        project_id=str(env.project.id), data=RebuildInvoiceRequest(completion_date=date(2026, 11, 20)),
        db=env.db, current_staff=env.boss)
    env.db.commit()

    row = env.db.query(InvoiceItem).filter(InvoiceItem.invoice_id == str(doc.invoice_id)).one()
    assert float(row.amount) == 1200.00
    # The column's limit, which Postgres enforces
    assert len(row.name) <= InvoiceItem.name.type.length
    assert row.description == f"{', '.join(names)}: Replace vinyl flooring"
    text = "".join(page.get_text() for page in fitz.open(stream=env.stored["pdf"], filetype="pdf"))
    assert row.description in " ".join(text.split())


def test_without_a_completion_date_it_asks_for_one(env):
    from fastapi import HTTPException

    from app.domains.rebuild.schemas import RebuildInvoiceRequest

    add_estimate_pdf(env)
    with pytest.raises(HTTPException) as e:
        env.api.create_invoice_from_estimate(
            project_id=str(env.project.id), data=RebuildInvoiceRequest(), db=env.db, current_staff=env.boss)
    assert e.value.status_code == 400


def test_without_a_company_to_issue_it_says_so(env):
    from fastapi import HTTPException

    from app.domains.contract.models import ClaimCompany
    from app.domains.rebuild.schemas import RebuildInvoiceRequest

    env.db.query(ClaimCompany).delete()
    env.db.commit()
    add_estimate_pdf(env)
    with pytest.raises(HTTPException) as e:
        env.api.create_invoice_from_estimate(
            project_id=str(env.project.id), data=RebuildInvoiceRequest(completion_date=date(2026, 11, 20)),
            db=env.db, current_staff=env.boss)
    assert e.value.status_code == 422
    assert "reconstruction company" in e.value.detail


def test_the_pdf_is_printed_again_after_the_invoice_is_edited(env):
    from app.domains.invoice.models import Invoice
    from app.domains.rebuild.schemas import RebuildInvoiceRequest

    add_estimate_pdf(env)
    doc = env.api.create_invoice_from_estimate(
        project_id=str(env.project.id), data=RebuildInvoiceRequest(completion_date=date(2026, 11, 20)),
        db=env.db, current_staff=env.boss)
    env.db.commit()
    env.db.query(Invoice).filter(Invoice.id == str(doc.invoice_id)).update({"invoice_number": "MJ-2026-0043"})
    env.db.commit()

    again = env.api.refresh_invoice_pdf(
        project_id=str(env.project.id), doc_id=str(doc.id), db=env.db, current_staff=env.boss)
    assert again.title == "Invoice MJ-2026-0043"
    assert env.stored["filename"].endswith(" - Invoice MJ-2026-0043.pdf")


# ---------------------------------------------------------------------------
# Whatever reads the document gets the invoice as it is now
# ---------------------------------------------------------------------------

def pdf_text(data):
    import fitz
    return " ".join("".join(page.get_text() for page in fitz.open(stream=data, filetype="pdf")).split())


@pytest.fixture
def made(env, monkeypatch):
    """The invoice made from the estimate, its PDF in a storage that keeps
    files by name; `prints` counts the PDFs rendered since"""
    from app.common.services.pdf_service import get_pdf_service
    from app.domains.rebuild import estimate_invoice
    from app.domains.rebuild.schemas import RebuildInvoiceRequest

    files = {}

    def upload(file_bytes, filename, **kw):
        # A new print takes the old one's place instead of leaving it behind
        assert kw["replace"] is True
        files[f"b2://docs/{filename}"] = file_bytes
        return {"file_url": f"b2://docs/{filename}"}

    class Storage:
        def download(self, url, max_bytes=None):
            if url not in files:
                raise FileNotFoundError(url)
            return files[url]
    monkeypatch.setattr('app.common.utils.storage_helpers.upload_bytes_to_storage', upload)
    monkeypatch.setattr('app.domains.storage.factory.StorageFactory.get_instance', lambda *a, **k: Storage())

    add_estimate_pdf(env)
    doc = env.api.create_invoice_from_estimate(
        project_id=str(env.project.id), data=RebuildInvoiceRequest(completion_date=date(2026, 11, 20)),
        db=env.db, current_staff=env.boss)
    env.db.commit()

    prints = []
    real = estimate_invoice._print_invoice

    def counted(*args):
        prints.append(1)
        return real(*args)
    monkeypatch.setattr(estimate_invoice, '_print_invoice', counted)
    assert get_pdf_service()
    return SimpleNamespace(doc_id=str(doc.id), invoice_id=str(doc.invoice_id), files=files, prints=prints)


def edit_kitchen(env, made, text="Kitchen: Edited on the Invoices page"):
    """An edit that leaves the totals, and so the invoice's own row, as they were"""
    from app.domains.invoice.models import InvoiceItem

    env.db.query(InvoiceItem).filter(
        InvoiceItem.invoice_id == made.invoice_id, InvoiceItem.name == "Kitchen",
    ).update({"description": text})
    env.db.commit()


def doc_row(env, made):
    from app.domains.rebuild.models import RebuildCompletionDoc

    env.db.expire_all()
    return env.db.query(RebuildCompletionDoc).filter(RebuildCompletionDoc.id == made.doc_id).one()


def read_viewer(env, made):
    response = env.api.serve_completion_doc_pdf(str(env.project.id), made.doc_id)
    assert "no-store" in response.headers["cache-control"]
    return response.body


def read_bundle(env, made):
    from app.domains.rebuild import completion_send

    _, files, failed = completion_send.collect(env.db, str(env.project.id), [made.doc_id])
    assert not failed
    return files[0]["data"]


def read_hub(env, made):
    from app.domains.client.document_files import read_hub_file

    doc = doc_row(env, made)
    return read_hub_file({"id": made.doc_id, "read": ("rebuild_doc", doc.file_url, None)}, max_bytes=10 ** 7)


@pytest.mark.parametrize("read", [read_viewer, read_bundle, read_hub])
def test_an_edited_invoice_is_what_every_reader_gets(env, made, read):
    assert "Replace cabinets" in pdf_text(read(env, made))
    assert made.prints == []  # unchanged: the stored PDF

    edit_kitchen(env, made)
    text = pdf_text(read(env, made))
    assert "Edited on the Invoices page" in text
    assert "Replace cabinets" not in text

    # Kept, over the one before: read again, by any of them, without printing
    assert len(made.files) == 1
    for again in (read_viewer, read_bundle, read_hub):
        assert "Edited on the Invoices page" in pdf_text(again(env, made))
    assert len(made.prints) == 1


def test_the_document_takes_the_invoices_new_number(env, made):
    from app.domains.invoice.models import Invoice

    env.db.query(Invoice).filter(Invoice.id == made.invoice_id).update({"invoice_number": "MJ-2026-0043"})
    env.db.commit()
    assert "MJ-2026-0043" in pdf_text(read_viewer(env, made))
    doc = doc_row(env, made)
    assert doc.title == "Invoice MJ-2026-0043"
    assert doc.file_name == "12 Oak St, Fairfax, VA 22030 - Invoice MJ-2026-0043.pdf"


def test_a_pdf_stored_before_or_lost_from_storage_is_printed_now(env, made):
    url = doc_row(env, made).file_url
    made.files[url] = made.files[url].split(b"\n%invoice-print:")[0]
    edit_kitchen(env, made)
    assert "Edited on the Invoices page" in pdf_text(read_viewer(env, made))

    made.files.clear()
    assert "Edited on the Invoices page" in pdf_text(read_viewer(env, made))
    assert len(made.prints) == 2


def test_a_print_that_cant_be_stored_is_still_shown(env, made, monkeypatch):
    def no_upload(**kw):
        raise RuntimeError("storage down")
    monkeypatch.setattr('app.common.utils.storage_helpers.upload_bytes_to_storage', no_upload)
    edit_kitchen(env, made)
    assert "Edited on the Invoices page" in pdf_text(read_viewer(env, made))


def test_the_old_pdf_never_stands_in_for_one_that_cant_be_printed(env, made, monkeypatch):
    from fastapi import HTTPException

    from app.domains.rebuild import completion_send, estimate_invoice

    def broken(*args):
        raise RuntimeError("out of memory")
    monkeypatch.setattr(estimate_invoice, '_print_invoice', broken)
    edit_kitchen(env, made)

    with pytest.raises(HTTPException) as e:
        env.api.serve_completion_doc_pdf(str(env.project.id), made.doc_id)
    assert e.value.status_code == 500
    _, files, failed = completion_send.collect(env.db, str(env.project.id), [made.doc_id])
    assert files == [] and failed == ["Invoice MJ-2026-0042"]
    with pytest.raises(RuntimeError):
        read_hub(env, made)


def test_once_its_invoice_is_deleted_the_last_pdf_stays(env, made):
    from app.domains.invoice.models import Invoice, InvoiceItem

    edit_kitchen(env, made)
    read_viewer(env, made)
    env.db.query(InvoiceItem).filter(InvoiceItem.invoice_id == made.invoice_id).delete()
    env.db.query(Invoice).filter(Invoice.id == made.invoice_id).delete()
    env.db.commit()
    for read in (read_viewer, read_bundle, read_hub):
        assert "Edited on the Invoices page" in pdf_text(read(env, made))


def test_a_printed_invoice_still_joins_the_one_pdf_of_all(env, made):
    from app.domains.rebuild import completion_send

    _, files, _ = completion_send.collect(env.db, str(env.project.id), [made.doc_id])
    assert "Replace cabinets" in pdf_text(completion_send.pdf_bundle(files))
