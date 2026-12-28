"""A water mitigation document signed in the annotator with the client's
signature on file: the claim's activity log says who put it on, and it's refused
without the client's OK, a client or a signature on file. Run through the API on
a throwaway SQLite database, with storage a stand-in."""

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
from app.core.database_factory import Base, SQLiteDatabase  # noqa: E402
from app.domains.auth.dependencies import get_current_staff  # noqa: E402
from app.domains.client.models import Claim, ClaimActivity, Client, ClientSignature  # noqa: E402
from app.domains.staff.models import Staff, StaffRole  # noqa: E402
from app.domains.water_mitigation.models import WaterMitigationJob, WMDocument  # noqa: E402
from app.main import app  # noqa: E402

AUTHORIZATION = 'Pat Owner allowed us to sign this document with their signature on file.'
ON_FILE = {'signature_on_file': 'true', 'authorized': 'true', 'authorization_text': AUTHORIZATION}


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


@pytest.fixture
def env(tmp_path, monkeypatch):
    database = SQLiteDatabase(f"sqlite:///{tmp_path / 'test.db'}")
    sa.event.listen(
        database.engine, 'connect', lambda conn, _: conn.execute('PRAGMA foreign_keys=OFF')
    )
    # A few tables use types SQLite can't make; nothing here touches those.
    for table in Base.metadata.sorted_tables:
        try:
            table.create(database.engine, checkfirst=True)
        except Exception:
            pass
    monkeypatch.setattr(database_factory, 'get_database', lambda: database)

    stored = []

    def store(file_bytes, filename, **kw):
        stored.append(filename)
        return {'file_path': f'docs/{filename}', 'file_size': len(file_bytes),
                'storage_provider': 'local', 'storage_file_id': f'docs/{filename}'}
    monkeypatch.setattr('app.common.utils.storage_helpers.upload_bytes_to_storage', store)

    s = database.get_session()
    staff = Staff(staff_number='S-1', first_name='Office', last_name='Person', email='office@example.com',
                  username='office', role=StaffRole.admin, hire_date=datetime(2026, 1, 1))
    client = Client(display_name='Pat Owner', owners=[])
    s.add(staff)
    s.add(client)
    s.flush()
    claim = Claim(client_id=client.id, claim_number='C-1', status='open')
    s.add(claim)
    s.flush()
    job = WaterMitigationJob(property_address='12 Oak St', homeowner_name='Pat Owner', claim_id=claim.id)
    s.add(job)
    s.commit()
    who = SimpleNamespace(id=str(staff.id), role=StaffRole.admin)
    app.dependency_overrides[get_current_staff] = lambda: who

    def get_db():
        session = database.get_session()
        try:
            yield session
        finally:
            session.close()
    app.dependency_overrides[database_factory.get_db_session] = get_db
    yield SimpleNamespace(s=s, http=TestClient(app), job=job, claim=claim, client=client, staff=staff, stored=stored)
    app.dependency_overrides.pop(get_current_staff, None)
    app.dependency_overrides.pop(database_factory.get_db_session, None)
    s.close()


def keep(env, kind='signature'):
    env.s.add(ClientSignature(client_id=env.client.id, kind=kind, signer_name='Pat Owner',
                              image='data:image/png;base64,c2ln', source='drawn'))
    env.s.commit()


def save(env, job_id=None, **form):
    return env.http.post(
        f'/api/water-mitigation/jobs/{job_id or env.job.id}/documents/upload-annotated-pdf',
        files={'pdf_file': ('COS.pdf', b'%PDF-signed', 'application/pdf')},
        data={'filename': '12 Oak St - COS.pdf', 'document_type': 'COS', **form},
    )


def signed(env):
    env.s.expire_all()
    return env.s.query(ClaimActivity).filter_by(activity_type='signed_on_file').all()


def documents(env):
    env.s.expire_all()
    return env.s.query(WMDocument).all()


def test_the_claim_says_who_signed_it_with_the_signature_on_file(env):
    keep(env)

    response = save(env, **ON_FILE)

    assert response.status_code == 200, response.text
    [entry] = signed(env)
    assert str(entry.claim_id) == str(env.claim.id)
    assert entry.title == "12 Oak St - COS signed with Pat Owner's signature on file"
    assert entry.description == f'Office Person applied it. {AUTHORIZATION}'
    assert (entry.related_entity_type, str(entry.related_entity_id)) == ('wm_job', str(env.job.id))
    assert str(entry.created_by_id) == str(env.staff.id)


def test_signing_a_document_saved_before_is_logged_too(env):
    keep(env)
    document_id = save(env).json()['id']
    assert signed(env) == []

    response = save(env, document_id=document_id, **ON_FILE)

    assert response.status_code == 200, response.text
    assert len(signed(env)) == 1
    assert len(documents(env)) == 1


def test_initials_alone_can_be_used(env):
    keep(env, 'initial')

    assert save(env, **ON_FILE).status_code == 200
    assert len(signed(env)) == 1


@pytest.mark.parametrize('form, reason', [
    ({'signature_on_file': 'true'}, 'Confirm the client allowed us'),
    (ON_FILE, 'no signature on file'),
])
def test_refused_with_nothing_stored(env, form, reason):
    if form is not ON_FILE:
        keep(env)

    response = save(env, **form)

    assert response.status_code == 400
    assert reason in response.json()['detail']
    assert (env.stored, documents(env), signed(env)) == ([], [], [])


def test_refused_on_a_job_with_no_client(env):
    job = WaterMitigationJob(property_address='')
    env.s.add(job)
    env.s.commit()

    response = save(env, job_id=job.id, **ON_FILE)

    assert response.status_code == 400
    assert 'no client' in response.json()['detail']


def test_a_document_signed_by_hand_is_not_logged(env):
    keep(env)

    assert save(env).status_code == 200
    assert signed(env) == []
