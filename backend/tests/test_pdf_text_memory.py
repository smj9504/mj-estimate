"""Reading a mailed PDF's text can't take the server down: it runs in a capped
process of its own. The morning mail poll was killed almost every day from
2026-11-26 on the 512MB instance, and pdfplumber needs over 500MB for a 1.3MB PDF
of drawings."""

import base64
import email
import io
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pymupdf
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.common.services import document_resources, pdf_text  # noqa: E402
from app.domains.email_ingestion import email_client, service  # noqa: E402
from app.domains.email_ingestion.classifier import extract_pdf_text_first_pages  # noqa: E402
from app.domains.storage.optimization import ImageOptimizer  # noqa: E402


def make_pdf(pages=1, lines=0):
    doc = pymupdf.open()
    for number in range(pages):
        page = doc.new_page()
        page.insert_text((50, 50), f'Claim Number 12345 page {number + 1}')
        if lines:
            xref = page.get_contents()[0]
            drawing = ' '.join(f'{i % 600} {i % 700} m {i * 7 % 600} {i * 3 % 700} l S' for i in range(lines))
            doc.update_stream(xref, doc.xref_stream(xref) + drawing.encode())
    data = doc.tobytes(deflate=True)
    doc.close()
    return data


@pytest.fixture
def readers(monkeypatch):
    """Which reader each child process ran"""
    ran = []
    real = subprocess.run

    def run(args, **kwargs):
        ran.append(args[3])
        return real(args, **kwargs)
    monkeypatch.setattr(pdf_text.subprocess, 'run', run)
    return ran


def test_only_the_first_pages_are_read(readers):
    text = extract_pdf_text_first_pages(make_pdf(pages=5), max_pages=3)
    assert 'page 3' in text and 'page 4' not in text
    assert readers == ['pdfplumber']


@pytest.mark.skipif(not sys.platform.startswith('linux'), reason='the cap needs setrlimit')
def test_a_pdf_too_heavy_for_the_cap_is_still_read(readers):
    text = extract_pdf_text_first_pages(make_pdf(lines=120_000))
    assert 'Claim Number 12345' in text
    assert readers == ['pdfplumber', 'mupdf']


def test_an_unreadable_pdf_has_no_text():
    assert extract_pdf_text_first_pages(b'%PDF-1.4 not much of a pdf') == ''
    assert extract_pdf_text_first_pages(b'') == ''


def test_a_reader_that_hangs_is_given_up_on(monkeypatch):
    def run(args, **kwargs):
        raise subprocess.TimeoutExpired(args, kwargs['timeout'])
    monkeypatch.setattr(pdf_text.subprocess, 'run', run)
    assert extract_pdf_text_first_pages(make_pdf()) == ''


@pytest.mark.parametrize('encoding,encode', [
    ('base64', base64.encodebytes),
    ('BASE64', lambda data: base64.encodebytes(data).replace(b'\n', b'\r\n')),
    ('base64', lambda data: base64.b64encode(data).rstrip(b'=')),  # broken padding
    ('8bit', lambda data: data),
])
def test_a_part_decodes_as_the_email_parser_would(encoding, encode):
    data = b'%PDF-1.4 ' + (os.urandom(1000) if encoding != '8bit' else b'plain words')
    header = f'Content-Type: application/pdf\r\nContent-Transfer-Encoding: {encoding}\r\n\r\n'.encode()
    body = encode(data)
    part = email.message_from_bytes(header)
    assert email_client._decode_part(part, header, body) == data
    assert email.message_from_bytes(header + body).get_payload(decode=True) == data


def test_a_messages_files_are_let_go_before_the_next_one_downloads():
    first = email_client.FetchedEmail(
        '1', '', '', None, '', '',
        attachments=[email_client.EmailAttachment('a.pdf', 'application/pdf', b'pdf')],
    )
    held = []

    def download():
        yield first
        held.append(list(first.attachments))
        yield email_client.FetchedEmail('2', '', '', None, '', '')

    for message in service._closing_transaction_between(MagicMock(), download()):
        if message is first:
            assert message.attachments
    assert held == [[]]


def test_a_picture_too_big_for_the_memory_left_is_stored_as_it_came(monkeypatch):
    original = io.BytesIO()
    Image.new('RGB', (2400, 2400)).save(original, 'PNG')
    data = original.getvalue()

    monkeypatch.setattr(document_resources, 'memory_headroom', lambda: 60 * document_resources.MIB)
    stored, details = ImageOptimizer.optimize(io.BytesIO(data))
    assert stored.read() == data
    assert details['optimized'] is False

    monkeypatch.setattr(document_resources, 'memory_headroom', lambda: None)
    assert ImageOptimizer.optimize(io.BytesIO(data))[1]['final_dimensions'] == '1920x1920'
