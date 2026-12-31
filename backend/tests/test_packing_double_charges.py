"""Nothing on a packing estimate is charged twice: a pantry or hallway isn't another
room, a second truck trip doesn't repeat the labor, a piece with a fixed price isn't
packed by the hour too, and what may be one thing listed twice is pointed out."""

import io
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError
from pypdf import PdfReader

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.domains.pack_calculation.export import generate_estimate_pdf  # noqa: E402
from app.domains.pack_calculation.packing_schemas import (  # noqa: E402
    CustomSpecialItem,
    ExistingItem,
    QuickEstimateRequest,
    RoomInput,
)
from app.domains.pack_calculation.room_count import (  # noqa: E402
    count_rooms,
    is_closed_storage_item,
    is_room,
    name_key,
)
from app.domains.pack_calculation.vision import _build_room_analysis_response  # noqa: E402
from tests.test_packing_export import BASE, _pdf, _photo_estimate, _seed, _text  # noqa: E402
from tests.test_packing_export import env  # noqa: E402,F401  (the fixture)
from tests.test_packing_item_plan import bedroom_items, calculator, estimate, item, room, seen  # noqa: E402
from tests.test_packing_totals import assert_adds_up  # noqa: E402


def lines(result, section):
    return {line['name']: line for line in result.section_details[section]['lines']}


def quick(presets, **extra):
    return calculator().calculate_estimate(QuickEstimateRequest(
        rooms=[RoomInput(preset=p) for p in presets], **extra,
    ))


# ── What counts as a room ─────────────────────

@pytest.mark.parametrize('name, counts', [
    ('Kitchen', True), ('Kitchen Pantry', False), ('Kitchen & Pantry', True), ('Pantry', False),
    ('Foyer', False), ('Foyer / Hallway', False), ('2F Hallway', False), ('Hallway (upstairs)', False),
    ('Hall Bathroom', True), ('Hall Bath', True), ('Bedroom 2 Closet', False), ('Master Bedroom + Closet', True),
    ('Stairs', False), ('Landing', False), ('Entryway', False),
    ('Living Room', True), ('Sunroom', True), ('Basement', True), ('Garage', True), ('Pantry Room', True),
    ('Unit 4', True), ('', True), (None, True),
])
def test_a_space_attached_to_a_room_is_not_a_room(name, counts):
    assert is_room(name) is counts


def test_rooms_are_counted_once():
    places = [('1st', 'Kitchen'), ('1st', 'kitchen '), ('2nd', 'Bedroom'), ('1st', 'Pantry')]
    assert count_rooms(places, same_name_is_one=True) == 2
    # A quick estimate's two bedrooms carry the same preset name
    assert count_rooms(places, same_name_is_one=False) == 3
    # A job that is only a closet is still a room's worth of work
    assert count_rooms([('1st', 'Closet')], same_name_is_one=True) == 1
    assert count_rooms([], same_name_is_one=True) == 0


def test_a_pantry_adds_its_contents_but_no_room():
    jars = item('Glass Jars', 'Kitchenware', 20, 'small', 'light', is_fragile=True)
    table = item('Dining Table', 'Furniture', 1, 'large', 'heavy')
    split, _ = estimate([room([table], 'Kitchen'), room([jars], 'Kitchen Pantry')])
    alone, _ = estimate([room([table], 'Kitchen')])

    assert split.total_rooms == 1
    assert split.total_items == 21
    assert split.grand_total > alone.grand_total
    assert '1st fl: 1 room,' in lines(split, 'Transport Out')['Content Carry-Out (floor-weighted)']['detail']
    assert (lines(split, 'Transport Out')['Truck Loading & Securing']['qty']
            == lines(alone, 'Transport Out')['Truck Loading & Securing']['qty'])
    assert split.notices == ["Kitchen Pantry isn't counted as a room; what's in it is priced."]
    assert_adds_up(split)


def test_one_room_split_over_two_entries_costs_its_overhead_once():
    first, second = bedroom_items()[:4], bedroom_items()[4:]
    split, _ = estimate([room(first), room(second)])
    whole, _ = estimate([room(first + second)])
    assert split.total_rooms == whole.total_rooms == 1
    for section, name in (('Transport Out', 'Truck Loading & Securing'), ('Pack-Out Labor', 'Standard Pack-Out')):
        assert lines(split, section)[name]['qty'] == lines(whole, section)[name]['qty']


def test_a_room_with_nothing_to_pack_costs_nothing():
    with_empty, _ = estimate([room(bedroom_items()), room([], 'Kitchen'), room([], 'Den', floor='2nd')])
    without, _ = estimate([room(bedroom_items())])
    assert with_empty.grand_total == without.grand_total
    assert with_empty.total_rooms == 1
    assert [s.room_name for s in with_empty.room_summaries] == ['Bedroom']


def test_the_estimate_list_counts_rooms_the_same_way(env):  # noqa: F811
    api, database, tmp_path = env
    ids, _ = _seed(database, tmp_path)
    box = {'name': 'Box', 'category': 'Other', 'quantity': 1, 'size': 'medium', 'weight': 'medium'}
    calc_id = _photo_estimate(api, ids, rooms=[
        {'room_name': name, 'items': [box]} for name in ('Foyer / Hallway', 'Kitchen', 'Den', 'Pantry')
    ])
    assert api.get(f'{BASE}/{calc_id}').json()['total_rooms'] == 2

    # The estimate's PDF still says where everything comes from, rooms first
    assert '1st Floor: Kitchen, Den, Foyer / Hallway, Pantry' in _text(_pdf(api.get(f'{BASE}/{calc_id}/export/pdf')))


# ── Contents nobody can see ───────────────────

def test_listed_cabinet_contents_come_off_the_allowance_for_unseen_ones():
    dresser = item('Dresser', 'Furniture', 1, 'large', 'heavy')
    few = item('Linens - closet', 'Other', 2, 'small', 'light')
    many = item('Clothes - closet and dresser drawers', 'Clothing', 400, 'small', 'light')
    calc = calculator()
    allowance = calc._unseen_hours(room([dresser]))
    assert calc._unseen_hours(room([dresser, few])) < allowance
    assert calc._unseen_hours(room([dresser, many])) == 0

    covered, _ = estimate([room([dresser, many])])
    open_room, _ = estimate([room([dresser])])
    says = 'contents inside closed cabinets'
    assert says in lines(open_room, 'Pack-Out Labor')['Standard Pack-Out']['detail']
    assert says not in lines(covered, 'Pack-Out Labor')['Standard Pack-Out']['detail']


@pytest.mark.parametrize('fields, closed', [
    (dict(name='Pots and Pans - base cabinets', category='Kitchenware'), True),
    (dict(name='Dresser Contents', category='Clothing'), True),
    (dict(name='Toiletries (vanity)', category='Other'), True),
    (dict(name='Utensils', category='Kitchenware', review_note='Not visible in the photos'), True),
    (dict(name='China Cabinet', category='Furniture'), False),
    (dict(name='Dish Set', category='Kitchenware'), False),
    (dict(name='Wardrobe Box', category='Other'), False),
])
def test_what_is_inside_closed_storage(fields, closed):
    assert is_closed_storage_item(item(**fields)) is closed


# ── More than one truck trip ──────────────────

def test_a_second_trip_repeats_the_van_not_the_labor(monkeypatch):
    rooms = [room(bedroom_items(), f'Bedroom {n}') for n in range(1, 7)]
    calc = type(calculator())
    monkeypatch.setattr(calc, 'estimate_storage_sf_from_items', lambda self, rooms: 500)
    one, _ = estimate(rooms)
    monkeypatch.setattr(calc, 'estimate_storage_sf_from_items', lambda self, rooms: 1400)
    three, _ = estimate(rooms)

    for section, van, carry, load in (
        ('Transport Out', "26' Moving Van", 'Content Carry-Out (floor-weighted)', 'Truck Loading & Securing'),
        ('Transport Back', "26' Moving Van - Return Trip", 'Content Carry-In (floor-weighted)',
         'Truck Loading & Securing - Return Trip'),
    ):
        assert lines(one, section)[van]['qty'] == 1
        assert lines(three, section)[van]['qty'] == 3
        assert lines(three, section)[carry]['qty'] == lines(one, section)[carry]['qty']
        assert lines(three, section)[load]['qty'] == lines(one, section)[load]['qty']
    assert_adds_up(three)


def test_a_quick_estimate_with_several_trips_loads_each_room_once(monkeypatch):
    monkeypatch.setattr(type(calculator()), 'estimate_storage_sf_from_rooms', lambda self, rooms: 1400)
    result = quick(['living_standard', 'kitchen_standard', *['bedroom_standard'] * 14], crew_size=4)
    out = lines(result, 'Transport Out')
    assert out["26' Moving Van"]['qty'] == 3
    # 16 rooms at half an hour each, by four people
    assert out['Loading / Unloading Labor']['qty'] == 16 * 0.5 * 4
    assert_adds_up(result)


# ── A piece with a fixed price ────────────────

PIANO = dict(category='Furniture', size='xlarge', weight='very_heavy', is_high_value=True, needs_disassembly=True)


def test_a_piece_with_a_fixed_price_is_not_packed_by_the_hour_too():
    listed, request = estimate([room([item('Upright Piano', **PIANO)], 'Living Room', special_items=['piano'])])
    assert [line['qty'] for line in lines(listed, 'Special Items').values()] == [1]
    labor = lines(listed, 'Pack-Out Labor')
    assert 'Furniture Disassembly' not in labor and 'Fragile / High-Care Items' not in labor
    assert not listed.materials.get('moving_blankets')
    # What's saved is what the estimator entered
    [saved] = request.rooms[0].items
    assert saved.needs_disassembly and saved.is_high_value

    unpriced, _ = estimate([room([item('Upright Piano', **PIANO)], 'Living Room')])
    assert 'Furniture Disassembly' in lines(unpriced, 'Pack-Out Labor')


def test_a_custom_fixed_price_covers_the_item_of_that_name():
    clock = item('Antique Clocks', 'Fragile', 1, 'large', 'heavy', is_fragile=True, needs_disassembly=True)
    result, _ = estimate([room([clock], custom_special_items=[CustomSpecialItem(name='antique clock', price=200)])])
    labor = lines(result, 'Pack-Out Labor')
    assert 'Furniture Disassembly' not in labor and 'Fragile / High-Care Items' not in labor


def test_each_room_with_a_piano_is_charged_for_one():
    rooms = [
        room([item('Upright Piano', **PIANO)], 'Living Room', special_items=['piano']),
        room([item('Grand Piano', **PIANO)], 'Music Room', special_items=['piano']),
    ]
    two, _ = estimate(rooms)
    assert [line['qty'] for line in lines(two, 'Special Items').values()] == [2]
    # Choosing it for the job as well doesn't make a third
    same, _ = estimate(rooms, special_items=['piano'])
    assert same.grand_total == two.grand_total


def test_only_as_many_pieces_as_were_paid_for_are_left_out():
    safes = item('Gun Safe', 'Furniture', 3, 'large', 'very_heavy', needs_disassembly=True)
    one_paid, _ = estimate([room([safes], special_items=['gun_safe'])])
    none_paid, _ = estimate([room([safes])])
    disassembly = [lines(r, 'Pack-Out Labor')['Furniture Disassembly']['qty'] for r in (one_paid, none_paid)]
    assert 0 < disassembly[0] < disassembly[1]


def test_a_piano_bench_is_still_packed():
    bench = item('Piano Bench', 'Furniture', 1, 'medium', 'medium')
    with_piano, _ = estimate([room([bench], special_items=['piano'])])
    without, _ = estimate([room([bench])])
    assert with_piano.sections['Pack-Out Labor'] == without.sections['Pack-Out Labor']


# ── Lines that read like the same thing ───────

@pytest.mark.parametrize('result', [
    estimate([room(bedroom_items())], storage_months=1)[0],
    quick(['bedroom_standard', 'kitchen_standard'], storage_months=1),
], ids=['photo', 'quick'])
def test_going_out_and_coming_back_are_told_apart(result):
    out, back = lines(result, 'Transport Out'), lines(result, 'Transport Back')
    assert not set(out) & set(back)


def test_the_pdf_groups_thousands():
    pdf = generate_estimate_pdf(estimate_data={
        'sections': {'Pack-Out Labor': 12345.6}, 'subtotal': 12345.6, 'grand_total': 12345.6,
        'section_details': {'Pack-Out Labor': {'lines': [
            {'name': 'Standard Pack-Out', 'qty': 2, 'unit': 'HR', 'rate': 6172.8, 'amount': 12345.6, 'detail': ''},
        ]}},
    })
    text = ' '.join(page.extract_text() for page in PdfReader(io.BytesIO(pdf)).pages)
    assert '$6,172.80' in text and '$12,345.60' in text
    assert '$12345.60' not in text


def test_an_estimate_keeps_its_number(env):  # noqa: F811
    import re
    api, database, tmp_path = env
    ids, _ = _seed(database, tmp_path)
    first = _photo_estimate(api, ids)
    # A claim has one estimate, saved over: another one is a job without the claim
    ids.claim = None
    second = _photo_estimate(api, ids)

    def number(calc_id):
        return re.search(r'EST-\w{4}-\d{4}-\d{4}', _text(_pdf(api.get(f'{BASE}/{calc_id}/export/pdf')))).group()

    assert number(first) == number(first) != number(second)


# ── The same thing listed twice ───────────────

def test_a_name_reads_the_same_in_any_case_order_or_number():
    assert name_key('Dining Chairs (oak)') == name_key('oak dining chair')
    assert name_key('Glass') != name_key('Gla')


def test_what_may_be_listed_twice_is_pointed_out():
    sofa = item('Sectional Sofa', 'Furniture', 1, 'xlarge', 'heavy')
    result, _ = estimate([
        room([sofa, item('Floor Lamp'), item('floor lamps')], 'Living Room'),
        room([sofa], 'Kitchen'),
        room([sofa], 'Basement', floor='basement'),
    ])
    assert result.notices == [
        "Floor Lamp is on 2 lines in Living Room. Remove one if it's the same piece.",
        'Sectional Sofa is listed in Living Room and Kitchen. Remove one if the photos show the same piece.',
    ]


def test_two_bedrooms_each_have_a_bed():
    result, _ = estimate([room(bedroom_items(), 'Bedroom 1'), room(bedroom_items(), 'Bedroom 2')])
    assert result.notices == []


def test_the_ai_reporting_a_listed_item_again_does_not_add_to_the_price():
    result = _build_room_analysis_response(
        {'items': [seen('Bookcase'), seen('Desk')], 'density': 'normal'}, 'Office',
        [ExistingItem(name='bookcases', quantity=1)],
    )
    again, new = result.items
    assert again.uncertain_fields == ['presence'] and 'already lists' in again.review_note
    assert new.uncertain_fields == []


def test_one_analysis_naming_an_item_twice_asks_about_the_count():
    result = _build_room_analysis_response(
        {'items': [seen('Bookcase'), seen('Bookcase')], 'density': 'normal'}, 'Office',
    )
    # One of the two is asked about, and that one comes first
    assert [i.uncertain_fields for i in result.items] == [['quantity'], []]


# ── Floors ────────────────────────────────────

@pytest.mark.parametrize('given, floor', [
    ('2nd Floor', '2nd'), ('Second', '2nd'), ('2', '2nd'), ('Main Level', '1st'), ('', '1st'), (None, '1st'),
    ('Basement', 'basement'), ('4th+', '4th+'), ('5th floor', '4th+'), ('3RD', '3rd'),
])
def test_a_floor_is_priced_as_the_floor_it_names(given, floor):
    assert room([], floor=given).floor == floor


def test_a_floor_nobody_knows_is_refused():
    with pytest.raises(ValidationError):
        room([], floor='upstairs somewhere')


# ── Editing a saved estimate ──────────────────

def test_editing_lines_keeps_every_total_in_step(env):  # noqa: F811
    api, database, tmp_path = env
    ids, _ = _seed(database, tmp_path)
    calc_id = _photo_estimate(api, ids)
    url = f'{BASE}/{calc_id}'
    before = api.get(url).json()

    details = before['section_details']
    line = details['Pack-Out Labor']['lines'][0]
    line['qty'] += 10
    line['amount'] = 1.0  # what the line says it costs doesn't count, qty x rate does
    # Totals sent along with the lines that don't agree with them don't stick
    assert api.put(url, json={'section_details': details, 'subtotal': 5, 'sections': {'Pack-Out Labor': 5}}).status_code == 200

    after = api.get(url).json()
    added = round(after['grand_total'] - before['grand_total'], 2)
    assert added == pytest.approx(10 * line['rate'], abs=0.02)
    for name, detail in after['section_details'].items():
        assert after['sections'][name] == round(sum(x['amount'] for x in detail['lines']), 2)
    assert after['subtotal'] == round(sum(after['sections'].values()), 2)
    assert after['grand_total'] == round(
        after['subtotal'] + after['op_amount'] + after['supplements_total'] + after['contingency_amount'], 2)


def test_lines_without_a_price_are_refused(env):  # noqa: F811
    api, database, tmp_path = env
    ids, _ = _seed(database, tmp_path)
    calc_id = _photo_estimate(api, ids)
    before = api.get(f'{BASE}/{calc_id}').json()
    resp = api.put(f'{BASE}/{calc_id}', json={'section_details': {'Extra': {'lines': [{'name': 'Extra'}]}}})
    assert resp.status_code == 422
    assert api.get(f'{BASE}/{calc_id}').json()['grand_total'] == before['grand_total']
