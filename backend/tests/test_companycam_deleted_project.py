"""A project deleted in CompanyCam still answers for itself, but 404 for its photos.
Picking dates for one must say so (404, so the page offers to find the project again),
not fail as a 500; and every caller catching HTTP errors still sees one."""

import asyncio
from pathlib import Path
from uuid import uuid4
import sys

import httpx
import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.client import api as client_api
from app.domains.client import claim_companycam
from app.domains.integrations.companycam.client import CompanyCamClient, CompanyCamProjectGone
from app.domains.water_mitigation import api as wm_api


def answering(status):
    def handler(request):
        return httpx.Response(status, json={} if status >= 400 else [], request=request)
    return handler


def photos_with(status):
    async def run():
        client = CompanyCamClient(api_key='test')
        client._shared_client = httpx.AsyncClient(transport=httpx.MockTransport(answering(status)))
        try:
            return await client.get_project_photos(4242)
        finally:
            await client._shared_client.aclose()
    return asyncio.run(run())


def test_a_404_says_the_project_is_gone_and_is_still_an_http_error():
    with pytest.raises(CompanyCamProjectGone) as raised:
        photos_with(404)
    assert isinstance(raised.value, httpx.HTTPStatusError)
    assert raised.value.project_id == 4242
    assert '4242' in str(raised.value)


def test_other_failures_stay_plain_http_errors():
    with pytest.raises(httpx.HTTPStatusError) as raised:
        photos_with(500)
    assert not isinstance(raised.value, CompanyCamProjectGone)


def gone(*args, **kwargs):
    request = httpx.Request('GET', 'https://api.companycam.com/v2/projects/4242/photos')
    raise CompanyCamProjectGone(4242, httpx.HTTPStatusError(
        '404', request=request, response=httpx.Response(404, request=request)))


class GoneService:
    async def get_companycam_photo_dates(self, job_id, companycam_project_id=None):
        gone()


def test_job_photo_dates_answer_404_for_a_deleted_project():
    with pytest.raises(HTTPException) as raised:
        asyncio.run(wm_api.get_companycam_photo_dates(uuid4(), None, service=GoneService()))
    assert raised.value.status_code == 404
    assert '4242' in raised.value.detail


def test_claim_photo_dates_answer_404_for_a_deleted_project(monkeypatch):
    async def photo_dates(claim_id, project_id):
        gone()
    monkeypatch.setattr(claim_companycam, 'photo_dates', photo_dates)
    with pytest.raises(HTTPException) as raised:
        asyncio.run(client_api.get_claim_companycam_photo_dates('c', 'k', '4242'))
    assert raised.value.status_code == 404
    assert '4242' in raised.value.detail
