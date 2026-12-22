"""A PDF sent from a phone's share sheet: the shortcut's key says whose it is,
the claim it names is suggested, and it waits for its sender to confirm.
Run through the API on a throwaway SQLite database."""

from datetime import datetime
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from sqlalchemy.dialects.postgresql import ARRAY, INET, JSONB, UUID as PG_UUID
from sqlalchemy.ext.compiler import compiles

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core import database_factory  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.database_factory import Base, SQLiteDatabase  # noqa: E402
from app.domains.auth.dependencies import get_current_staff  # noqa: E402
from app.domains.client.models import Claim, Client  # noqa: E402
from app.domains.company.models import Company  # noqa: E402
from app.domains.contract.models import ClaimCompany  # noqa: E402
from app.domains.email_ingestion.models import EmailAccount, EmailIngestionLog  # noqa: E402
from app.domains.file.models import File  # noqa: E402
from app.domains.file.service import FileService  # noqa: E402
from app.domains.phone_share import service as phone_share  # noqa: E402
from app.domains.phone_share.models import PhoneShareKey  # noqa: E402
from app.domains.staff.models import Staff, StaffCompany, StaffRole  # noqa: E402
from app.main import app  # noqa: E402


@compiles(JSONB, 'sqlite')
def _jsonb(type_, compiler, **kw):
    return 'JSON'


@compiles(ARRAY, 'sqlite')
def _array(type_, compiler, **kw):
    return 'JSON'


@compiles(INET, 'sqlite')
def _inet(type_, compiler, **kw):
    return 'VARCHAR(45)'


@compiles(PG_UUID, 'sqlite')
def _uuid(type_, compiler, **kw):
    return 'VARCHAR(36)'


APP = 'https://app.example.com'
BASE = '/api/phone-share'
ROLES = {'admin': StaffRole.admin, 'alice': StaffRole.staff, 'bob': StaffRole.staff}


def pdf(*lines):
    """A real one-page PDF, laid out as the carrier's: one line per string"""
    from io import BytesIO

    from reportlab.pdfgen import canvas

    out = BytesIO()
    page = canvas.Canvas(out)
    for i, line in enumerate(lines):
        page.drawString(60, 760 - 20 * i, line)
    page.save()
    return out.getvalue()


def estimate_pdf(claim_number='01009980000', address='410 Harbor Ln'):
    return pdf(
        'December 21, 2026',
        f'DANA WHITFIELD            Claim Number: {claim_number}',
        f'{address}                 Date of Loss: 7/1/2026',
        'Summary For Coverage C - Personal Property',
        'Replacement Cost Value   Less Recoverable Depreciation   Actual Cash Value (ACV)',
        'Total ACV Settlement     $6,504.91     Deductible $0.00',
    )


@pytest.fixture
def env(tmp_path, monkeypatch):
    database = SQLiteDatabase(f"sqlite:///{tmp_path / 'test.db'}")
    sa.event.listen(
        database.engine, 'connect', lambda conn, _: conn.execute('PRAGMA foreign_keys=OFF')
    )
    for table in Base.metadata.sorted_tables:
        try:
            table.create(database.engine, checkfirst=True)
        except Exception:
            pass
    monkeypatch.setattr(database_factory, 'get_database', lambda: database)
    monkeypatch.setattr(phone_share, 'get_database', lambda: database)
    monkeypatch.setattr(settings, 'FRONTEND_URL', APP)

    async def upload_file(self, file_data, original_filename, content_type, context,
                          context_id, category='general', description=None, uploaded_by=None):
        row = File(
            filename=original_filename, original_name=original_filename,
            content_type=content_type, size=len(file_data.read()), url='/x',
            context=context, context_id=context_id, category=category, uploaded_by=uploaded_by,
        )
        self.repository.session.add(row)
        self.repository.session.flush()
        return {'id': str(row.id), 'url': '/x'}
    monkeypatch.setattr(FileService, 'upload_file', upload_file)

    session = database.get_session()
    ours = Company(name='Rebuild Inc', company_type='contractor')
    theirs = Company(name='Other Co', company_type='contractor')
    session.add(ours)
    session.add(theirs)
    staff = {
        name: Staff(
            staff_number=f'S-{name}', first_name=name.title(), last_name='Test',
            email=f'{name}@example.com', username=name, role=role,
            hire_date=datetime(2026, 1, 1), is_active=True, can_login=True,
        )
        for name, role in ROLES.items()
    }
    for row in staff.values():
        session.add(row)
    dana = Client(display_name='Dana Whitfield', address='410 Harbor Lane, Laurel, MD 20707')
    session.add(dana)
    session.flush()
    claim = Claim(client_id=dana.id, claim_number='01009980000', status='open')
    session.add(claim)
    session.flush()
    session.add(StaffCompany(staff_id=staff['alice'].id, company_id=ours.id))
    session.add(StaffCompany(staff_id=staff['bob'].id, company_id=theirs.id))
    session.add(ClaimCompany(claim_id=claim.id, company_id=ours.id, role='reconstruction'))
    session.commit()
    ids = {name: str(row.id) for name, row in staff.items()}
    ids.update(dana=str(dana.id), claim=str(claim.id), ours=str(ours.id))
    session.close()

    current = {}
    app.dependency_overrides[get_current_staff] = lambda: current['staff']

    def get_db():
        session = database.get_session()
        try:
            yield session
            session.commit()
        finally:
            session.close()
    app.dependency_overrides[database_factory.get_db_session] = get_db

    def as_(name):
        current['staff'] = SimpleNamespace(
            id=ids[name], role=ROLES[name], username=name, full_name=f'{name.title()} Test',
        )
        return TestClient(app, raise_server_exceptions=True)

    yield SimpleNamespace(as_=as_, ids=ids, database=database)
    app.dependency_overrides.pop(get_current_staff, None)
    app.dependency_overrides.pop(database_factory.get_db_session, None)


def make_key(env, name='alice'):
    r = env.as_(name).post(f'{BASE}/key')
    assert r.status_code == 200, r.text
    return r.json()['key']


def share(key, data, name='estimate.pdf'):
    return TestClient(app).post(
        BASE, data={'key': key}, files={'file': (name, data, 'application/pdf')},
    )


def shared_id(response):
    assert response.status_code == 200, response.text
    url = response.json()['url']
    assert url.startswith(f'{APP}/share/')
    return url.rsplit('/', 1)[1]


def refused(response, reason):
    assert response.status_code >= 400
    assert response.json()['url'] == f'{APP}/share/failed/{reason}'


def rows(env, model):
    session = env.database.get_session()
    try:
        return session.query(model).all()
    finally:
        session.close()


def test_a_shared_estimate_suggests_the_claim_it_names(env):
    log_id = shared_id(share(make_key(env), estimate_pdf()))

    shared = env.as_('alice').get(f'{BASE}/{log_id}').json()
    assert shared['status'] == 'pending'
    assert shared['claim_id'] == env.ids['claim']
    assert shared['client_name'] == 'Dana Whitfield'
    assert shared['match_method'] == 'claim_number'
    assert shared['is_insurance_estimate'] is True
    assert shared['document_type'] is None
    # Nothing is filed until its sender says so
    (stored,) = rows(env, File)
    assert (stored.context, stored.category) == ('phone-share', 'pending-estimate')


def test_the_address_finds_the_claim_when_its_number_doesnt(env):
    log_id = shared_id(share(make_key(env), estimate_pdf(claim_number='99999999999')))
    shared = env.as_('alice').get(f'{BASE}/{log_id}').json()
    assert (shared['claim_id'], shared['match_method']) == (env.ids['claim'], 'address')


def test_a_longer_house_number_is_another_house(env):
    log_id = shared_id(share(
        make_key(env), estimate_pdf(claim_number='99999999999', address='1410 Harbor Ln')
    ))
    assert env.as_('alice').get(f'{BASE}/{log_id}').json()['client_id'] is None


def test_another_companys_claim_isnt_suggested_or_named(env):
    log_id = shared_id(share(make_key(env, 'bob'), estimate_pdf()))
    shared = env.as_('bob').get(f'{BASE}/{log_id}').json()
    assert shared['status'] == 'pending'
    assert shared['client_id'] is shared['client_name'] is shared['claim_id'] is None
    # Unmatched, it is bob's (and an admin's) to see
    assert env.as_('alice').get(f'{BASE}/{log_id}').status_code == 404
    assert env.as_('admin').get(f'{BASE}/{log_id}').status_code == 200


def test_its_sender_files_it_from_the_review_endpoints(env):
    log_id = shared_id(share(make_key(env), estimate_pdf()))
    alice = env.as_('alice')
    logs = alice.get('/api/email-ingestion/logs', params={'status': 'pending'})
    assert logs.status_code == 200, logs.text
    (listed,) = logs.json()
    assert listed['id'] == log_id
    assert listed['email_account_id'] is None
    assert listed['shared_by_staff_id'] == env.ids['alice']

    filed = alice.post(f'/api/email-ingestion/logs/{log_id}/assign', json={
        'client_id': env.ids['dana'], 'claim_id': env.ids['claim'],
        'document_type': 'carrier-letter',
    })
    assert filed.status_code == 200, filed.text
    shared = alice.get(f'{BASE}/{log_id}').json()
    assert (shared['status'], shared['document_type']) == ('uploaded', 'carrier-letter')
    (stored,) = rows(env, File)
    assert (stored.context, str(stored.context_id)) == ('claim-document', env.ids['claim'])

    # And it can be taken back
    assert alice.post(f'/api/email-ingestion/logs/{log_id}/unfile').status_code == 200
    assert alice.get(f'{BASE}/{log_id}').json()['status'] == 'pending'


def test_a_claim_made_for_a_shared_pdf_goes_to_the_senders_company(env):
    log_id = shared_id(share(make_key(env), estimate_pdf()))
    alice = env.as_('alice')
    made = alice.post(f'/api/email-ingestion/logs/{log_id}/assign', json={
        'client_id': env.ids['dana'], 'create_claim': True, 'claim_number': 'NEW-1',
        'document_type': 'other',
    })
    assert made.status_code == 200, made.text
    assert (made.json()['matched_claim_id'], env.ids['ours']) in {
        (str(c.claim_id), str(c.company_id)) for c in rows(env, ClaimCompany)
    }


def test_sharing_the_same_pdf_again_opens_the_first(env):
    key, data = make_key(env), estimate_pdf()
    first = shared_id(share(key, data))
    assert shared_id(share(key, data)) == first
    assert len(rows(env, EmailIngestionLog)) == 1
    # One that was dismissed starts over
    env.as_('alice').post(f'/api/email-ingestion/logs/{first}/skip', json={'reason': 'no'})
    assert shared_id(share(key, data)) != first


def test_the_same_pdf_in_someone_elses_mail_isnt_opened(env):
    data = estimate_pdf(claim_number='99999999999', address='5 Nowhere')
    first = shared_id(share(make_key(env, 'bob'), data))
    assert shared_id(share(make_key(env, 'alice'), data)) != first


def test_keys_are_hashed_replaced_and_turned_off(env):
    old = make_key(env)
    assert old not in {k.key_hash for k in rows(env, PhoneShareKey)}
    new = make_key(env)
    refused(share(old, estimate_pdf()), 'key')
    status = env.as_('alice').get(f'{BASE}/key').json()
    assert status['has_key'] is True and status['last_used_at'] is None

    shared_id(share(new, estimate_pdf()))
    status = env.as_('alice').get(f'{BASE}/key').json()
    assert status['last_used_at'] is not None
    assert 'key' not in status

    assert env.as_('alice').delete(f'{BASE}/key').status_code == 204
    refused(share(new, estimate_pdf()), 'key')
    refused(share('', estimate_pdf()), 'key')


def test_someone_who_left_cant_share(env):
    key = make_key(env)
    session = env.database.get_session()
    session.query(Staff).filter(Staff.id == env.ids['alice']).update({'can_login': False})
    session.commit()
    session.close()
    refused(share(key, estimate_pdf()), 'key')
    assert rows(env, EmailIngestionLog) == []


def test_a_refusal_opens_the_page_that_explains_it(env, monkeypatch):
    key = make_key(env)
    refused(share(key, b'\x89PNG....', 'photo.png'), 'type')
    refused(TestClient(app).post(BASE, data={'key': key}), 'type')
    refused(TestClient(app).post(BASE, data={'key': key}, files=[
        ('file', ('a.pdf', estimate_pdf(), 'application/pdf')),
        ('file', ('b.pdf', estimate_pdf(), 'application/pdf')),
    ]), 'many')
    monkeypatch.setattr(phone_share, 'MAX_PDF_BYTES', 10)
    refused(share(key, estimate_pdf()), 'size')
    monkeypatch.undo()


def test_the_shortcut_opens_the_address_the_key_was_made_at(env):
    other = next(o for o in settings.CORS_ORIGINS if o != "*")
    key = env.as_('alice').post(
        f'{BASE}/key', headers={"origin": other}
    ).json()['key']
    assert share(key, estimate_pdf()).json()['url'].startswith(f"{other}/share/")
    # Never at a site that isn't the app's
    key = env.as_('alice').post(
        f'{BASE}/key', headers={'origin': 'https://evil.example.com'}
    ).json()['key']
    assert share(key, estimate_pdf()).json()['url'].startswith(f'{APP}/share/')


def test_the_name_from_the_share_sheet():
    assert phone_share.pdf_name('HARBOR_FINAL_DRAFT') == 'HARBOR_FINAL_DRAFT.pdf'
    assert phone_share.pdf_name('a/b\\c.PDF') == 'c.PDF'
    assert phone_share.pdf_name(None) == 'Shared document.pdf'


def test_emailed_attachments_are_still_scoped_by_company(env):
    session = env.database.get_session()
    box = EmailAccount(
        display_name='Office', email_address='o@x.com', username='o@x.com',
        encrypted_password='x', company_id=env.ids['ours'],
    )
    session.add(box)
    session.flush()
    session.add(EmailIngestionLog(
        email_account_id=box.id, message_id='<m1>', attachment_name='a.pdf', status='pending',
    ))
    session.commit()
    session.close()
    assert len(env.as_('alice').get('/api/email-ingestion/logs').json()) == 1
    assert env.as_('bob').get('/api/email-ingestion/logs').json() == []
