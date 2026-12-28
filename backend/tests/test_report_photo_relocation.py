"""Report photos follow their category when it changes; no database required."""
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.water_mitigation.service import WaterMitigationService, _best_section_index

JOB = uuid4()


def section(title, *photo_ids):
    return {'id': title, 'title': title, 'photos': [{'photo_id': p, 'caption': ''} for p in photo_ids]}


def relocate(sections, changes):
    """changes: [(photo_id, old_category, new_category)]"""
    config = SimpleNamespace(sections=sections)
    service = object.__new__(WaterMitigationService)
    service.report_config_repo = SimpleNamespace(find_by_job_id=lambda job_id: config)
    snapshots = [{'photo_id': p, 'job_id': JOB, 'old_category': old} for p, old, _ in changes]
    moved = service.relocate_report_photos_for_category_change(
        snapshots, {p: new for p, _, new in changes})
    return moved, {s['title']: [p['photo_id'] for p in s['photos']] for s in config.sections}


def test_best_section_matches_auto_assign_rules():
    sections = [section('Property Overview'), section('Day 1 - Drying'), section('Day 2 - Drying')]
    assert _best_section_index(sections, 'day-2') == 2
    assert _best_section_index(sections, 'day-7') is None
    assert _best_section_index(sections, 'property-overview') == 0
    assert _best_section_index(sections, 'documentation') is None


def test_auto_placed_photo_moves_to_new_category_section():
    a, b = str(uuid4()), str(uuid4())
    moved, result = relocate(
        [section('Day 1', a, b), section('Day 2'), section('Day 3')],
        [(a, 'day-1', 'day-3')])
    assert moved == 1
    assert result == {'Day 1': [b], 'Day 2': [], 'Day 3': [a]}


def test_manually_placed_photo_stays():
    a = str(uuid4())
    # A day-1 photo the user put in the Day 2 section by hand
    moved, result = relocate([section('Day 1'), section('Day 2', a), section('Day 3')],
                             [(a, 'day-1', 'day-3')])
    assert moved == 0
    assert result['Day 2'] == [a]


def test_photo_leaves_report_when_new_category_has_no_section():
    a, b = str(uuid4()), str(uuid4())
    moved, result = relocate([section('Day 1', a, b), section('Day 2')], [(a, 'day-1', 'documentation')])
    assert moved == 1
    assert result == {'Day 1': [b], 'Day 2': []}


def test_manually_placed_photo_stays_when_new_category_has_no_section():
    a = str(uuid4())
    moved, result = relocate([section('Day 1'), section('Day 2', a)], [(a, 'day-1', 'documentation')])
    assert moved == 0
    assert result['Day 2'] == [a]


def test_photo_not_in_report_is_not_added():
    moved, result = relocate([section('Day 1'), section('Day 2')], [(str(uuid4()), 'day-1', 'day-2')])
    assert moved == 0
    assert result == {'Day 1': [], 'Day 2': []}


def test_caller_id_casing_does_not_matter():
    a = str(uuid4())
    snapshots_id = a
    config = SimpleNamespace(sections=[section('Day 1', a), section('Day 2')])
    service = object.__new__(WaterMitigationService)
    service.report_config_repo = SimpleNamespace(find_by_job_id=lambda job_id: config)
    moved = service.relocate_report_photos_for_category_change(
        [{'photo_id': snapshots_id, 'job_id': JOB, 'old_category': 'day-1'}], {a.upper(): 'day-2'})
    assert moved == 1
    assert config.sections[1]['photos'][0]['photo_id'] == a


@pytest.mark.parametrize("category, title", [
    ('reading-wet', 'Moisture Readings - Wet'),
    ('reading-drying', 'Moisture Readings - Drying'),
    ('reading-dry', 'Moisture Readings - Dry'),
    ('drying-process', 'Drying Process'),
    ('wet-area', 'Wet Area'),
])
def test_readings_and_their_neighbours_find_their_own_section(category, title):
    # Same cases as reportSections.test.ts in the frontend
    titles = ['Wet Area', 'Drying Process', 'Moisture Readings - Wet', 'Moisture Readings - Drying', 'Moisture Readings - Dry']
    for order in (titles, titles[::-1]):
        assert order[_best_section_index([section(t) for t in order], category)] == title


def test_readings_only_match_reading_sections():
    others = [section('Drying Process'), section('Wet Area'), section('Monitoring - Day 3')]
    assert _best_section_index(others, 'reading-dry') is None
    assert _best_section_index(others, 'reading-wet') is None
    assert _best_section_index([*others, section('Moisture Readings')], 'reading-dry') == 3
    # And equipment photos stay out of the drying readings
    assert _best_section_index([section('Moisture Readings - Drying')], 'drying-process') is None


def test_refiled_day_photos_get_a_reading_section_instead_of_leaving_the_report():
    a, b, c = (str(uuid4()) for _ in range(3))
    moved, result = relocate(
        [section('Monitoring - Day 1', a), section('Monitoring - Day 3', b, c)],
        [(a, 'day-1', 'reading-dry'), (b, 'day-3', 'reading-dry'), (c, 'day-3', 'reading-wet')])
    assert moved == 3
    assert result == {
        'Monitoring - Day 1': [], 'Monitoring - Day 3': [],
        'Moisture Readings - Dry': [a, b], 'Moisture Readings - Wet': [c],
    }
