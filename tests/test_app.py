"""Route planner: what is shown, dead ends, loops that measure what was asked, and what a stranger can make it do."""
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import routes as r
from app.main import app

STEP = .001  # degrees; about 111 m going north


def answer(stretches, start=(10.0, 20.0)):
    """A BRouter reply over an invented grid: [(tags, [(north, east), ...]), ...]"""
    line, rows = [[start[1], start[0], 100.0]], [['Longitude', 'Latitude', 'Elevation', 'Distance', 'WayTags']]
    for tags, steps in stretches:
        length = 0
        for north, east in steps:
            length += r.metres((start[0], 0), (start[0]+north*STEP, east*STEP))
            line.append([round(line[-1][0]+east*STEP, 6), round(line[-1][1]+north*STEP, 6), 100.0])
        rows.append([str(round(line[-1][0]*1e6)), str(round(line[-1][1]*1e6)), '100', str(round(length)), tags])
    return {'geometry': {'coordinates': line}, 'properties': {'messages': rows}}


def opt(feature, wanted=()):
    return r.option(*r.stretches(feature), wanted)


def square(side):
    return answer([('highway=track', [(1, 0)]*side+[(0, 1)]*side), ('highway=unclassified', [(-1, 0)]*side+[(0, -1)]*side)])


@pytest.fixture
def routes(tmp_path, monkeypatch):
    (tmp_path/'segments').mkdir()
    for name in ('E20_N10', 'W10_N40'):
        (tmp_path/'segments'/f'{name}.rd5').touch()
    monkeypatch.setattr(r, 'SEGMENTS', tmp_path/'segments')
    r.forecast.cache_clear()
    r.ask_geocoder.cache_clear()
    sent = []

    def post(url, data, timeout):
        sent.append((url, data))
        side = max(1, round(data['roundTripDistance']/111)) if 'roundTripDistance' in data else 5
        return httpx.Response(200, request=httpx.Request('POST', url), json={'features': [square(side)]})
    monkeypatch.setattr(r.httpx, 'post', post)
    return TestClient(app, base_url='https://testserver'), sent


@pytest.mark.parametrize('tags,kind', [
    ('highway=trunk', 'main'), ('highway=secondary_link', 'main'), ('highway=tertiary surface=asphalt', 'minor'),
    ('highway=unclassified', 'quiet'), ('highway=unclassified surface=gravel', 'dirt'), ('highway=track', 'dirt'),
    ('highway=track tracktype=grade1', 'quiet'), ('highway=path', 'dirt'), ('highway=cycleway surface=gravel', 'green'), ('highway=path surface=asphalt', 'quiet')])
def test_kinds_of_road(tags, kind):
    assert r.classify(dict(t.split('=') for t in tags.split())) == kind


def test_dead_end_is_cut():
    spur = answer([('highway=unclassified', [(1, 0)]*5), ('highway=track', [(0, 1)]*4+[(0, -1)]*4), ('highway=unclassified', [(1, 0)]*5)])
    o = opt(spur)
    assert o['shares'] == {'quiet': 100} and o['repeatedPct'] == 0 and len(o['track']) == 11
    assert o['distanceM'] == pytest.approx(1112, abs=5) and o['sections'] == [{'kind': 'quiet', 'end': 10}]


def test_small_turn_back_to_the_same_crossing_is_cut_but_not_a_real_loop():
    def with_turn(size):
        return opt(answer([('highway=unclassified', [(5, 0)]), ('highway=track', [(size, 0), (0, size), (-size, 0), (0, -size)]),
                                ('highway=unclassified', [(5, 0)])]))
    assert with_turn(.5)['shares'] == {'quiet': 100}
    assert with_turn(2)['shares']['dirt'] > 40


def test_a_place_the_user_asked_for_is_never_cut():
    spur = answer([('highway=unclassified', [(1, 0)]*5), ('highway=track', [(0, 1)]*4+[(0, -1)]*4), ('highway=unclassified', [(1, 0)]*5)])
    ends = [(10.0, 20.0), (10.01, 20.0)]
    assert 'dirt' in opt(spur, [ends[0], (10.005, 20.004), ends[1]])['shares']
    # The pin fell a few metres off the road: passing by is enough.
    assert opt(spur, [ends[0], (10.005, 20.0005), ends[1]])['shares'] == {'quiet': 100}


def test_climb_ignores_ripples():
    def up(*heights):
        return r.climb([(0, 0, h) for h in heights])
    assert up(100, 150, 100) == 50 and up(100, 104, 100, 104, 100) == 0 and up(100, 130, 110, 140) == 60
    assert up() == 0 and r.climb([(0, 0, None)]) == 0


def test_loop_measures_what_was_asked_and_coordinates_go_in_the_body(routes):
    c, sent = routes
    got = c.post('/api/plan', json={'sport': 'run', 'shape': 'loop', 'points': [{'lat': 10, 'lon': 20}], 'km': 10})
    assert got.status_code == 200, got.text
    assert got.json()['options'][0]['distanceM'] == pytest.approx(10000, rel=.05)
    assert all('?' not in url and data['profile'] == 'run-1-any-any' and data['lonlats'] == '20.000000,10.000000' for url, data in sent)


def test_point_to_point_goes_through_the_middle_and_can_accept_traffic(routes):
    c, sent = routes
    points = [{'lat': 10, 'lon': 20}, {'lat': 10.1, 'lon': 20.1}, {'lat': 10.2, 'lon': 20}]
    assert c.post('/api/plan', json={'sport': 'road', 'avoid': False, 'shape': 'points', 'points': points}).status_code == 200
    assert sent[0][1]['profile'] == 'road-0-any-any' and sent[0][1]['lonlats'].count('|') == 2


def test_a_loop_that_starts_right_at_a_crossing_keeps_its_kinds():
    loop = square(5)
    loop['properties']['messages'].insert(1, ['20000000', '10000000', '100', '0', 'highway=cycleway'])
    assert opt(loop)['shares'] == {'dirt': 50, 'quiet': 50}


def test_a_stretch_is_taken_elsewhere_and_the_rest_stays(routes, monkeypatch):
    c, _ = routes
    ends = [{'lat': 10, 'lon': 20}, {'lat': 10.04, 'lon': 20}]
    request = {'sport': 'run', 'shape': 'points', 'points': ends}
    straight = opt(answer([('highway=unclassified', [(1, 0)]*40)]))

    def post(url, data, timeout):
        """Streets every 111 m: first across, then up. A closed street is only reported."""
        a, b = [tuple(map(float, p.split(','))) for p in data['lonlats'].split('|')]
        east, north = round((b[0]-a[0])/STEP), round((b[1]-a[1])/STEP)
        across, up = [(0, east//abs(east or 1))]*abs(east), [(north//abs(north or 1), 0)]*abs(north)
        steps = across+up if east > 0 else up+across
        if dead_end and 'nogos' in data:
            return httpx.Response(400, text='no track found')
        if dead_end:
            steps = up+across if east > 0 else across+up
        return httpx.Response(200, request=httpx.Request('POST', url), json={'features': [answer([('highway=track', steps)], (a[1], a[0]))]})
    dead_end = False
    monkeypatch.setattr(r.httpx, 'post', post)
    body = {'request': request, 'option': straight, 'segment': 20, 'grab': {'lat': 10.0195, 'lon': 20}, 'to': {'lat': 10.02, 'lon': 20.003}}
    got = c.post('/api/bend', json=body).json()
    new = got['option']
    assert new['track'][0] == straight['track'][0] and new['track'][-1] == straight['track'][-1]
    assert [10.02, 20.003, 100.0] in new['track'] and new['repeatedPct'] == 0
    assert [s['kind'] for s in new['sections']] == ['quiet', 'dirt', 'quiet'] and got['bends'] == [body['to']]
    far = [p for p in new['track'] if p[0] < 10.01 or p[0] > 10.03]
    assert far == [p for p in straight['track'] if p[0] < 10.01 or p[0] > 10.03]
    # A second one far away keeps the first; one next to it takes its place.
    second = body | {'option': new, 'bends': got['bends'], 'segment': 3, 'grab': {'lat': 10.0025, 'lon': 20}, 'to': {'lat': 10.003, 'lon': 20.002}}
    assert len(c.post('/api/bend', json=second).json()['bends']) == 2
    at = new['track'].index([10.02, 20.003, 100.0])
    again = second | {'segment': at, 'grab': body['to'], 'to': {'lat': 10.02, 'lon': 20.005}}
    assert c.post('/api/bend', json=again).json()['bends'] == [again['to']]
    assert c.post('/api/bend', json=body | {'segment': 999}).status_code == 422
    dead_end = True
    got = c.post('/api/bend', json=body)
    assert got.status_code == 422 and 'otra salida' in got.json()['detail']


def test_hills_choose_the_profile_and_the_order(routes):
    c, sent = routes
    request = {'sport': 'run', 'shape': 'loop', 'km': 10, 'points': [{'lat': 10, 'lon': 20}]}
    assert c.post('/api/plan', json=request | {'hills': 'steep'}).status_code == 200
    assert {d['profile'] for _, d in sent} == {'run-1-steep-any'} and len({d['roundTripStartDirection'] for _, d in sent}) == 16
    assert all(isinstance(d['roundTripStartDirection'], int) for _, d in sent)
    low, high = ({'distanceM': 10000, 'ascentM': m, 'shares': {'dirt': 100}, 'repeatedPct': 0} for m in (100, 300))
    for hills, best in (('flat', low), ('steep', high)):
        assert min((low, high), key=lambda o: r.cost(o, r.Request(**request, hills=hills))) is best


def test_a_figure_for_the_climb_is_looked_for_around_the_nearest(routes, monkeypatch):
    c, sent = routes
    request = {'sport': 'run', 'shape': 'loop', 'km': 10, 'points': [{'lat': 10, 'lon': 20}], 'hills': 'custom'}
    assert c.post('/api/plan', json=request).status_code == 422
    assert c.post('/api/plan', json=request | {'ascent': 0}).status_code == 422
    tried = []

    def loop(req, side):
        tried.append((side, req.hills))
        return {'distanceM': 10000, 'ascentM': side, 'shares': {'dirt': 100}, 'repeatedPct': 0,
                'track': [[10, 20, 0], [10+side/1e4, 20, 0]], 'sections': [], 'turns': []}
    monkeypatch.setattr(r, 'loop', loop)
    assert c.post('/api/plan', json=request | {'ascent': 180}).json()['options'][0]['ascentM'] == 180 and len(tried) == 16
    tried.clear()
    assert c.post('/api/plan', json=request | {'ascent': 900}).status_code == 200  # there is none: the nearest ones
    assert len(tried) == 24 and sum(hills == 'steep' for _, hills in tried) == 4
    # Point to point, whatever each profile finds; the engine has none for a figure.
    ways = {'sport': 'run', 'shape': 'points', 'points': [{'lat': 10, 'lon': 20}, {'lat': 10.01, 'lon': 20}], 'hills': 'custom', 'ascent': 90}
    assert c.post('/api/plan', json=ways).status_code == 200
    assert {d['profile'].split('-')[2] for _, d in sent} == {'any', 'flat', 'steep'}
    assert r.Request(**ways | {'hills': 'any'}).ascent is None


def test_there_and_back_is_the_same_way_in_reverse(routes):
    c, _ = routes
    request = {'sport': 'gravel', 'shape': 'points', 'points': [{'lat': 10, 'lon': 20}, {'lat': 10.01, 'lon': 20}]}
    one = opt(answer([('highway=track', [(1, 0)]*20), ('highway=unclassified', [(0, 1)]*20)]))
    both = r.there_and_back(one)
    assert both['track'] == one['track']+one['track'][-2::-1] and both['distanceM'] == 2*one['distanceM']
    assert both['sections'] == [{'kind': 'dirt', 'end': 20}, {'kind': 'quiet', 'end': 60}, {'kind': 'dirt', 'end': 80}]
    assert c.post('/api/plan', json=request | {'back': True}).json()['options'][0]['track'][0][:2] == [10, 20]
    assert c.post('/api/plan', json=request | {'back': True, 'shape': 'loop', 'points': request['points'][:1], 'km': 5}).status_code == 422
    # Grabbing segment 5 on the way there or its twin on the way back is the same.
    seen = []
    for segment in (5, 76):
        body = {'request': request | {'back': True}, 'option': both, 'segment': segment, 'grab': {'lat': 10.0045, 'lon': 20}, 'to': {'lat': 10.0045, 'lon': 19.997}}
        got = c.post('/api/bend', json=body)
        seen.append(got.json())
        if got.status_code == 200:
            track = got.json()['option']['track']
            assert track == track[::-1]
    assert seen[0] == seen[1]


def test_out_and_back_from_one_place_measures_what_was_asked(routes, monkeypatch):
    c, sent = routes

    def post(url, data, timeout):
        sent.append((url, data))
        a, b = [tuple(map(float, p.split(','))) for p in data['lonlats'].split('|')]
        steps = [((b[1]-a[1])/STEP/7, (b[0]-a[0])/STEP/7)]*7  # long stretches: it has to turn round inside one
        return httpx.Response(200, request=httpx.Request('POST', url), json={'features': [answer([('highway=track', steps)], (a[1], a[0]))]})
    monkeypatch.setattr(r.httpx, 'post', post)
    body = {'sport': 'run', 'shape': 'out', 'points': [{'lat': 40, 'lon': -8}], 'km': 10}
    found = c.post('/api/plan', json=body).json()['options']
    assert len(found) == 3 and len({d['lonlats'] for _, d in sent}) == 16
    for o in found:
        assert o['distanceM'] == pytest.approx(10000, abs=20) and o['track'] == o['track'][::-1] and o['track'][0][:2] == [40, -8]
    # Dragging one half drags the other.
    bent = c.post('/api/bend', json={'request': body, 'option': found[0], 'segment': 3, 'grab': dict(zip(('lat', 'lon'), found[0]['track'][3])), 'to': {'lat': 40.01, 'lon': -8.01}})
    assert bent.status_code == 422 or bent.json()['option']['track'] == bent.json()['option']['track'][::-1]


@pytest.mark.parametrize('body', [
    {'shape': 'out', 'points': [{'lat': 1, 'lon': 1}]}, {'shape': 'out', 'points': [{'lat': 1, 'lon': 1}]*2, 'km': 5},
    {'shape': 'points', 'points': [{'lat': 1, 'lon': 1}]}, {'shape': 'loop', 'points': [{'lat': 1, 'lon': 1}]},
    {'shape': 'loop', 'points': [{'lat': 1, 'lon': 1}], 'km': 900}, {'shape': 'loop', 'points': [{'lat': 100, 'lon': 1}], 'km': 5}])
def test_incomplete_requests(routes, body):
    c, sent = routes
    assert c.post('/api/plan', json={'sport': 'run'} | body).status_code == 422 and not sent


def test_engine_reasons_are_told_in_words(routes, monkeypatch):
    c, _ = routes
    body = {'sport': 'run', 'shape': 'loop', 'points': [{'lat': 10, 'lon': 20}], 'km': 5}
    for text, words in (('datafile E20_N10.rd5 not found', 'fuera de la zona'), ('from-position not mapped in existing datafile', 'ningún camino cerca')):
        monkeypatch.setattr(r.httpx, 'post', lambda *a, _t=text, **k: httpx.Response(400, text=_t))
        got = c.post('/api/plan', json=body)
        assert got.status_code == 422 and words in got.json()['detail']

    def down(*a, **k):
        raise httpx.ConnectError('private detail')
    monkeypatch.setattr(r.httpx, 'post', down)
    got = c.post('/api/plan', json=body)
    assert got.status_code == 503 and 'private' not in got.text


PLAN = {'sport': 'run', 'shape': 'loop', 'points': [{'lat': 10, 'lon': 20, 'name': 'Calle Mayor'}], 'km': 5}


def test_nothing_is_calculated_outside_the_map_or_too_far(routes):
    c, sent = routes
    got = c.post('/api/plan', json=PLAN | {'points': [{'lat': 48, 'lon': 2}]})
    assert got.status_code == 422 and 'zona' in got.json()['detail']
    far = {'sport': 'run', 'shape': 'points', 'points': [{'lat': 40.1, 'lon': -9.9}, {'lat': 44.9, 'lon': -5.1}]}
    got = c.post('/api/plan', json=far)
    assert got.status_code == 422 and 'larga' in got.json()['detail'] and not sent


def test_only_a_few_at_once_and_never_for_long(routes, monkeypatch):
    c, _ = routes
    monkeypatch.setattr(r, '_slots', r.threading.BoundedSemaphore(1))
    monkeypatch.setattr(r._slots, 'acquire', lambda timeout: False)
    assert c.post('/api/plan', json=PLAN).json()['detail'] == r.BUSY
    monkeypatch.undo()


def test_a_slow_engine_is_given_up(routes, monkeypatch):
    c, _ = routes
    monkeypatch.setattr(r, 'BUDGET', .2)

    def slow(url, data, timeout):
        assert timeout <= .2
        time.sleep(timeout)
        raise httpx.ReadTimeout('')
    monkeypatch.setattr(r.httpx, 'post', slow)
    start = time.monotonic()
    got = c.post('/api/plan', json=PLAN)
    assert got.status_code == 503 and 'tarda' in got.json()['detail'] and time.monotonic()-start < 2


def test_a_loop_near_enough_is_given_when_the_time_runs_out(routes, monkeypatch):
    c, _ = routes
    calls = []

    def post(url, data, timeout):
        calls.append(data)
        if len(calls) > 8:
            raise httpx.ReadTimeout('')
        return httpx.Response(200, request=httpx.Request('POST', url), json={'features': [square(12)]})  # 5.3 km
    monkeypatch.setattr(r.httpx, 'post', post)
    monkeypatch.setattr(r, '_pool', r.ThreadPoolExecutor(8))
    assert c.post('/api/plan', json=PLAN).json()['options'][0]['distanceM'] == pytest.approx(5300, abs=20)


def test_a_made_up_track_with_everything_in_one_place_does_not_hold_the_server():
    many = 40_000
    points = [(10+(i % 7)*1e-6, 20+(i % 11)*1e-6, 1, None) for i in range(many)]
    start = time.monotonic()
    r.option(points, ['dirt']*(many-1), [(10, 20)])
    assert time.monotonic()-start < 8


def test_errors_do_not_repeat_what_was_sent(routes):
    c, _ = routes
    got = c.post('/api/plan', json=PLAN | {'<script>': 'secreto'})
    assert got.status_code == 422 and 'secreto' not in got.text and 'script' not in got.text
    for path in ('/docs', '/openapi.json', '/redoc'):
        assert c.get(path).status_code == 404


def test_wind_is_asked_once_for_the_same_hour_and_place(routes, monkeypatch):
    c, _ = routes
    asked = []

    def get(url, params, timeout):
        asked.append(params)
        return httpx.Response(200, request=httpx.Request('GET', url), json={'hourly': {
            'time': ['2026-12-30T10:00'], 'wind_speed_10m': [12.4], 'wind_direction_10m': [270]}})
    monkeypatch.setattr(r.httpx, 'get', get)
    for _ in range(2):
        assert c.post('/api/plan', json=PLAN | {'depart': '2026-12-30T10:00'}).json()['wind'] == {'speed': 12, 'from': 270}
    assert len(asked) == 1 and asked[0]['latitude'] == 10
    assert c.post('/api/plan', json=PLAN | {'depart': '2027-12-30T10:00'}).status_code == 422


def test_the_ground_asked_for_chooses_the_profile_and_the_order(routes):
    c, sent = routes
    assert c.post('/api/plan', json=PLAN | {'sport': 'walk', 'ground': 'dirt'}).status_code == 200
    assert {d['profile'] for _, d in sent} == {'walk-1-any-dirt'}
    sent.clear()
    assert c.post('/api/plan', json=PLAN | {'sport': 'gravel', 'ground': 'paved'}).status_code == 200
    assert {d['profile'] for _, d in sent} == {'gravel-1-any-any'}
    assert c.post('/api/plan', json=PLAN | {'ground': '../x'}).status_code == 422
    paved, dirt = ({'distanceM': 5000, 'ascentM': 0, 'shares': {k: 100}, 'repeatedPct': 0} for k in ('quiet', 'dirt'))
    for ground, best in (('paved', paved), ('dirt', dirt)):
        assert min((paved, dirt), key=lambda o: r.cost(o, r.Request(**PLAN, ground=ground))) is best
