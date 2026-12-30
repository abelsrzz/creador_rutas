"""Public route planner: point to point, a loop of N km or N km there and back, away from cars and towards dirt.

The engine (BRouter with OpenStreetMap data) runs next to it. Searched addresses go to the public geocoder of the IGN
and, only when a route has to start against the wind, its start rounded to about 10 km goes to Open-Meteo.
Coordinates travel in POST bodies, never in URLs, to stay out of the access logs.
Everything here is reachable by anyone: each calculation has a deadline and only a few run at once.
"""
import logging
import os
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
from functools import lru_cache
from math import atan2, cos, degrees, floor, hypot, radians, sin
from pathlib import Path
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

log = logging.getLogger('rutas')
logging.getLogger('httpx').setLevel(logging.WARNING)  # it writes whole addresses, with what was searched
router = APIRouter(prefix='/api')
URL = os.environ.get('ROUTER_URL', 'http://brouter:17777')+'/brouter'
SEGMENTS = Path(os.environ.get('SEGMENTS_DIR', '/segments'))  # the map the engine reads, one file per 5 x 5 degrees
GEOCODER = 'https://www.cartociudad.es/geocoder/api/geocoder/'
FORECAST = 'https://api.open-meteo.com/v1/forecast'
Sport = Literal['run', 'road', 'mtb', 'gravel', 'hike', 'walk']
Kind = Literal['main', 'minor', 'quiet', 'dirt', 'green']
MAIN = {f'{k}{s}' for k in ('motorway', 'trunk', 'primary', 'secondary') for s in ('', '_link')}
FIRM = {'asphalt', 'paved', 'concrete', 'paving_stones', 'sett', 'cobblestone', 'metal'}
ROUNDS, TOLERANCE = 4, .03
PROFILE = {'custom': 'any'}  # the engine cannot aim at a figure
NEAR = .05  # of the metres up asked for
SMALL_TURN, REACH = 300, 100  # m
LOOK_BACK = 100  # points: a made-up track with thousands of points in a few metres must not hold the server
RIPPLE = 10  # m, as the engine does
BLOCK = 25  # m
LONGEST = 200  # km
BUDGET = 45  # s for a whole calculation, waiting included: below the 55 s nginx waits and the 60 s usual in a proxy
DEAD_END = 'Ese camino no tiene otra salida: habría que volver por el mismo sitio. La ruta no ha cambiado.'
BUSY = 'Ahora mismo hay muchas rutas calculándose. Vuelve a intentarlo en unos segundos.'
_pool = ThreadPoolExecutor(4, thread_name_prefix='routes')  # same as the engine's own threads
_slots = threading.BoundedSemaphore(2)


@contextmanager
def slot():
    if not _slots.acquire(timeout=8):
        raise HTTPException(503, BUSY)
    try:
        yield
    finally:
        _slots.release()


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class Point(Strict):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class Stop(Point):
    name: str | None = Field(default=None, max_length=300)  # how it was found; the engine ignores it


class Request(Strict):
    sport: Sport
    avoid: bool = True
    hills: Literal['any', 'flat', 'steep', 'custom'] = 'any'
    ascent: int | None = Field(default=None, ge=1, le=10_000)  # m up in all, with custom hills
    ground: Literal['any', 'paved', 'dirt'] = 'any'
    shape: Literal['points', 'loop', 'out']  # out: from one place, there and back by the same way
    points: list[Stop] = Field(min_length=1, max_length=12)
    km: float | None = Field(default=None, ge=1, le=LONGEST)
    back: bool = False  # return by the same way
    turn: int = Field(default=0, ge=0, le=7)  # other directions for the same loop or way out
    _until: float = PrivateAttr(default=0)

    @model_validator(mode='after')
    def complete(self):
        if self.hills != 'custom':
            self.ascent = None
        elif self.ascent is None:
            raise ValueError('Escribe los metros de desnivel.')
        if self.sport not in ('run', 'walk'):  # the others already say what they go on
            self.ground = 'any'
        if self.shape == 'loop' and (len(self.points) != 1 or self.km is None):
            raise ValueError('Una ruta circular necesita un punto de salida y los kilómetros.')
        if self.shape == 'points' and len(self.points) < 2:
            raise ValueError('Marca la salida y la llegada.')
        if self.shape == 'loop' and self.back:
            raise ValueError('Una ruta circular ya vuelve a la salida.')
        if self.shape == 'out':
            if len(self.points) != 1 or self.km is None:
                raise ValueError('Una ida y vuelta necesita un punto de salida y los kilómetros.')
            self.back = True
        return self

    def start(self):
        """Checks that need no engine, and the clock."""
        for p in self.points:
            covered(p)
        places = spots(self.points)
        straight = sum(metres(a, b) for a, b in zip(places, places[1:]))/1000
        if self.shape == 'points' and straight*(1+self.back) > LONGEST:
            raise HTTPException(422, f'La ruta es demasiado larga: el máximo son {LONGEST} km en línea recta entre los puntos.')
        self._until = time.monotonic()+BUDGET


class Plan(Request):
    depart: datetime | None = None  # local time there to leave: the route starts against the wind of that hour


class Search(Strict):
    text: str = Field(min_length=3, max_length=120)


class Found(Strict):
    id: str = Field(min_length=1, max_length=80)
    type: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=300)


class Section(Strict):
    kind: Kind
    end: int = Field(ge=1)  # index in track of its last point


class Option(Strict):
    distanceM: int = Field(gt=0, le=1_000_000)
    ascentM: int = Field(ge=0, le=50_000)
    shares: dict[Kind, int]
    repeatedPct: int = Field(ge=0, le=100)
    track: list[tuple[float, float, float | None]] = Field(min_length=2, max_length=40_000)
    sections: list[Section] = Field(min_length=1, max_length=20_000)
    turns: list[tuple[int, int]] = Field(default=[], max_length=20_000)  # index in track, exit (0: not a roundabout)

    @model_validator(mode='after')
    def consistent(self):
        ends = [s.end for s in self.sections]
        if ends != sorted(ends) or ends[-1] != len(self.track)-1:
            raise ValueError('La ruta no está completa.')
        if any(not 0 <= i < len(self.track) for i, _ in self.turns):
            raise ValueError('La ruta no es válida.')
        if any(abs(lat) > 90 or abs(lon) > 180 for lat, lon, _ in self.track):
            raise ValueError('La ruta no es válida.')
        return self


class Bend(Strict):
    request: Request
    option: Option
    segment: int = Field(ge=1)  # index in track of the point where the grabbed segment ends
    grab: Point
    to: Point
    bends: list[Point] = Field(default=[], max_length=40)  # places it was already taken to


def classify(tags):
    """How a stretch feels to someone without a car. The only place that decides it."""
    way, surface = tags.get('highway', ''), tags.get('surface')
    if way in MAIN:
        return 'main'
    if way in ('tertiary', 'tertiary_link'):
        return 'minor'
    if way == 'cycleway':
        return 'green'  # no cars; the map seldom says what the ground is like
    if surface:
        return 'quiet' if surface in FIRM else 'dirt'
    if way == 'track':
        return 'quiet' if tags.get('tracktype') == 'grade1' else 'dirt'
    return 'dirt' if way in ('path', 'bridleway') else 'quiet'


def metres(a, b):
    """Flat-earth distance: under 0.1 % off at the length of a stretch between two points."""
    x = radians(b[1]-a[1])*cos(radians((a[0]+b[0])/2))
    return hypot(x, radians(b[0]-a[0]))*6_371_000


def trim(points, kinds, wanted):
    """Cut the dead ends: in and out by the same way, or a small turn back to the same crossing.

    The engine makes a loop with invisible points, and one of them may fall down a blind alley.
    `wanted` are the places the user asked for: a cut must still pass within REACH of them,
    or as near as the place itself says in third position.
    """
    stops = [min(range(len(points)), key=lambda i: metres(points[i], w)) for w in wanted]
    kept = [(0, None, 0.0)]  # index in points, kind of the stretch that arrives, metres so far
    for i in range(1, len(points)):
        here = points[i][:2]
        step = metres(points[kept[-1][0]], here)
        if not step:
            continue
        kept.append((i, kinds[i-1], kept[-1][2]+step))
        for back in range(len(kept)-3, max(-1, len(kept)-3-LOOK_BACK), -1):
            length = kept[-1][2]-kept[back][2]
            if length > SMALL_TURN and back < len(kept)-3:
                break
            if points[kept[back][0]][:2] == here:
                lost = [w for w, stop in zip(wanted, stops) if kept[back][0] < stop < i]
                if all(metres(here, w) <= (*w, REACH)[2] for w in lost):
                    del kept[back+1:]
                break
    return [points[i] for i, _, _ in kept], [kind for _, kind, _ in kept[1:]]


def climb(points):
    """Metres up, ignoring the ripples of the elevation data."""
    heights = [p[2] for p in points if p[2] is not None]
    up, low, high = 0, *(heights[:1]*2 or [0, 0])
    for h in heights:
        high = max(high, h)
        if high-h >= RIPPLE:
            if high-low >= RIPPLE:
                up += high-low
            low = high = h
        elif h < low and high-low < RIPPLE:
            low = high = h
    return round(up+(high-low if high-low >= RIPPLE else 0))


def stretches(feature):
    """Points of a BRouter answer and the kind of road that arrives at each one after the first."""
    line = feature['geometry']['coordinates']
    # The fourth value marks a turn to take: the exit of a roundabout, or 0.
    exits = {hint[0]: hint[2] for hint in feature['properties'].get('voicehints') or []}
    points = [(round(c[1], 6), round(c[0], 6), c[2] if len(c) > 2 else None, exits.get(i)) for i, c in enumerate(line)]
    keys = [(round(c[0]*1e6), round(c[1]*1e6)) for c in line]
    head, *rows = feature['properties']['messages']
    col, kinds, at = {name: i for i, name in enumerate(head)}, [], 0
    so_far, places = [0.0], defaultdict(list)
    for a, b in zip(points, points[1:]):
        so_far.append(so_far[-1]+metres(a, b))
    for i, key in enumerate(keys):
        places[key].append(i)
    for row in rows:
        kind = classify(dict(t.split('=', 1) for t in row[col['WayTags']].split() if '=' in t))
        # Each row ends at a point of the line. The route may pass it twice: its length tells which one
        # (0 when it was asked to start right at a crossing).
        ends = [i for i in places[int(row[col['Longitude']]), int(row[col['Latitude']])] if i >= at]
        if not ends:
            continue
        at = min(ends, key=lambda i: abs(so_far[i]-so_far[at]-int(row[col['Distance']])))
        kinds += [kind]*(at-len(kinds))
    if not kinds:
        raise ValueError('Route without sections')
    return points, kinds+[kinds[-1]]*(len(points)-1-len(kinds))


def option(points, kinds, wanted=()):
    """A route as the app uses it: track, coloured sections and shares."""
    points, kinds = trim(points, kinds, wanted)
    if not kinds:
        raise NoRoute('La salida y la llegada están en el mismo sitio.')
    lengths, sections = Counter(), []
    for i, kind in enumerate(kinds, 1):
        lengths[kind] += metres(points[i-1], points[i])
        if sections and sections[-1]['kind'] == kind:
            sections[-1]['end'] = i
        else:
            sections.append({'kind': kind, 'end': i})
    total = sum(lengths.values())
    seen = set()
    repeated = 0
    for a, b in zip(points, points[1:]):
        pair = frozenset((a[:2], b[:2]))
        repeated += metres(a, b) if pair in seen else 0
        seen.add(pair)
    return {'distanceM': max(1, round(total)), 'ascentM': climb(points), 'shares': {k: round(100*v/total) for k, v in lengths.items()},
            'repeatedPct': round(100*repeated/total), 'track': [list(p[:3]) for p in points], 'sections': sections,
            'turns': [[i, p[3]] for i, p in enumerate(points) if p[3] is not None]}


class NoRoute(Exception):
    pass


def spots(points):
    return [(p.lat, p.lon) for p in points]


def covered(p):
    """The engine names its files by the south-west corner of 5 x 5 degrees."""
    lon, lat = floor(p.lon/5)*5, floor(p.lat/5)*5
    name = f"{'W' if lon < 0 else 'E'}{abs(lon)}_{'S' if lat < 0 else 'N'}{abs(lat)}.rd5"
    if not (SEGMENTS/name).is_file():
        raise HTTPException(422, 'Ese punto queda fuera de la zona disponible.')


def ask(req, points, **extra):
    data = {'lonlats': '|'.join(f'{p.lon:.6f},{p.lat:.6f}' for p in points), 'profile': f'{req.sport}-{int(req.avoid)}-{PROFILE.get(req.hills, req.hills)}-{req.ground}',
            'alternativeidx': 0, 'format': 'geojson',
            'timode': 2, **extra}  # says the turns to take; the profile asks for them too
    left = req._until-time.monotonic()
    if left <= 0:
        raise TimeoutError
    response = httpx.post(URL, data=data, timeout=left)
    if response.status_code == 400:
        text = response.text
        if 'datafile' in text and 'not found' in text:
            raise NoRoute('Ese punto queda fuera de la zona disponible.')
        if 'not mapped' in text:
            raise NoRoute('No hay ningún camino cerca de uno de los puntos. Muévelo un poco.')
        raise NoRoute('No hay forma de unir esos puntos por caminos permitidos. Prueba a mover alguno.')
    response.raise_for_status()
    return stretches(response.json()['features'][0])


def loop(req, direction):
    """BRouter takes a radius, not a length: correct it until the loop measures what was asked."""
    target, best = req.km*1000, None
    radius = target/7
    for _ in range(ROUNDS):
        try:
            found = option(*ask(req, req.points, engineMode=4, roundTripDistance=round(radius),
                                roundTripStartDirection=direction, roundTripPoints=4), spots(req.points))
        except (TimeoutError, httpx.TimeoutException):
            if best is None or abs(best['distanceM']-target) > .15*target:
                raise
            break  # near enough, and there is no time for more
        if best is None or abs(found['distanceM']-target) < abs(best['distanceM']-target):
            best = found
        if abs(found['distanceM']-target) <= TOLERANCE*target:
            break
        radius *= min(2, max(.5, target/found['distanceM']))
    return best


def cut(points, kinds, length):
    """The first metres of a way, ending in the middle of a stretch if need be."""
    done = 0
    for i, (a, b) in enumerate(zip(points, points[1:]), 1):
        step = metres(a, b)
        if done+step >= length > done:
            t = (length-done)/step
            end = (*(round(x+(y-x)*t, 6) for x, y in zip(a[:2], b[:2])), b[2] if None in (a[2], b[2]) else a[2]+(b[2]-a[2])*t, None)
            return [*points[:i], end], kinds[:i]
        done += step
    return points, kinds


def outward(req, direction):
    """Half of what was asked towards one side: a way to a place a bit further, cut where one has to turn round."""
    [start], half = req.points, req.km*500
    far, angle = degrees((half*1.1+100)/6_371_000), radians(direction)
    end = Point(lat=start.lat+far*cos(angle), lon=start.lon+far*sin(angle)/cos(radians(start.lat)))
    points, kinds = trim(*ask(req, [start, end]), spots([start]))
    return option(*cut(points, kinds, half), spots([start]))


def through(req, alternative):
    return option(*ask(req, req.points, alternativeidx=alternative), spots(req.points))


def miss(o, req):
    """How far it is from the metres up asked for. A few metres are nothing on a flat route."""
    return abs(o['ascentM']-req.ascent)/max(100, req.ascent)


def cost(o, req):
    """Own ordering: missing the distance, going back over the same way, cars, dirt on a road bike and tarmac without one."""
    off = abs(o['distanceM']-req.km*1000)/(req.km*1000) if req.km else 0
    cars = o['shares'].get('main', 0)*3+o['shares'].get('minor', 0) if req.avoid else 0
    loose, firm = o['shares'].get('dirt', 0), o['shares'].get('quiet', 0)
    if req.ground != 'any':
        ground = loose if req.ground == 'paved' else firm
    elif req.sport == 'road':
        ground = loose*3
    else:  # On a walk either will do; the rest go out for the dirt.
        ground = 0 if req.sport == 'walk' else firm/4
    # Metres climbed per km, which is what tells a hilly route from a flat one of another length.
    climb = miss(o, req)*500 if req.hills == 'custom' else o['ascentM']/o['distanceM']*1000*{'any': 0, 'flat': 8, 'steep': -8}[req.hills]
    return off*300+o['repeatedPct']+cars+ground+climb


@lru_cache(256)
def forecast(lat, lon, hour):
    """Wind by 'YYYY-MM-DDTHH:00'. `hour` only makes the answer expire. Failures are not kept."""
    fields = ('wind_speed_10m', 'wind_direction_10m')
    response = httpx.get(FORECAST, params={'latitude': lat, 'longitude': lon, 'hourly': ','.join(fields), 'timezone': 'auto', 'forecast_days': 7}, timeout=6)
    response.raise_for_status()
    hourly = response.json()['hourly']
    return dict(zip(hourly['time'], zip(*(hourly[f] for f in fields))))


def wind_at(point, depart):
    """{'speed', 'from'} at that hour, with the degrees it comes from, or an error the user can read."""
    try:
        rows = forecast(round(point.lat, 1), round(point.lon, 1), int(time.time()//3600))
    except Exception as exc:
        log.warning('weather forecast: %s', type(exc).__name__)
        raise HTTPException(503, 'No hay previsión del viento en este momento.') from None
    speed, source = rows.get(f'{depart:%Y-%m-%dT%H}:00') or (None, None)
    if speed is None or source is None:
        raise HTTPException(422, 'No hay previsión del viento para esa hora.')
    return {'speed': round(speed), 'from': round(source)}


def against(track, source):
    """How much each half of the way goes against a wind from there: 1 straight into it, -1 pushed by it."""
    parts = [(metres(a, b), degrees(atan2((b[1]-a[1])*cos(radians(a[0])), b[0]-a[0]))) for a, b in zip(track, track[1:])]
    half, done, sums = sum(d for d, _ in parts)/2, 0, [0, 0]
    for d, bearing in parts:
        sums[done >= half] += d*cos(radians(bearing-source))
        done += d
    return [s/half if half else 0 for s in sums]


def wind_cost(o, wind):
    first, second = against(o['track'], wind['from'])
    return (second-first)*20*min(1, wind['speed']/20)


def ways(o):
    return {frozenset((tuple(a[:2]), tuple(b[:2]))) for a, b in zip(o['track'], o['track'][1:])}


def distinct(found, limit=3):
    kept = []
    for o in found:
        mine = ways(o)
        if all(len(mine & other) < .7*len(mine) for _, other in kept):
            kept.append((o, mine))
        if len(kept) == limit:
            break
    return [o for o, _ in kept]


@lru_cache(1024)
def ask_geocoder(what, params):
    response = httpx.get(GEOCODER+what, params=dict(params), timeout=8)
    response.raise_for_status()
    return None if response.status_code == 204 else response.json()  # 204: it knows nothing by that name


def geocode(what, **params):
    try:
        return ask_geocoder(what, tuple(params.items()))
    except Exception as exc:
        log.warning('address search: %s', type(exc).__name__)
        raise HTTPException(503, 'El buscador de direcciones no responde. También puedes tocar el mapa.') from None


def position(place):
    # The geocoder answers 0, 0 when it has no coordinates.
    return {'lat': place['lat'], 'lon': place['lng']} if place.get('lat') and place.get('lng') else None


def tidy(name):
    small = {'de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'da', 'do', 'das', 'dos'}
    words = [w if w.strip('()') in small else w[:1].upper()+w[1:] for w in name.lower().split()]
    return ' '.join(words) if name.isupper() else name


@router.post('/places')
def places(search: Search):
    rows = []
    for p in geocode('candidates', q=search.text, limit=6) or []:
        kind = p.get('type') or ''
        name = p.get('muni') if kind.lower() == 'municipio' else p.get('poblacion') if kind == 'poblacion' else None
        name = tidy(name or (p.get('address') or '').rsplit(', ', 1)[0])
        detail = dict.fromkeys(x for x in (p.get('poblacion'), p.get('muni'), p.get('province')) if x and x != name)
        if name and p.get('id'):
            rows.append({'id': str(p['id']), 'type': kind, 'name': name, 'detail': ', '.join(detail), 'at': position(p)})
    return {'places': rows}


@router.post('/places/at')
def place_at(found: Found):
    at = position(geocode('find', id=found.id, type=found.type, q=found.name) or {})
    if at is None:
        raise HTTPException(404, 'Ese sitio no tiene posición. Elige otro o toca el mapa.')
    return at


def to_a_side(req, direction):
    if req.shape == 'loop':
        return loop(req, direction)
    return there_and_back(outward(req, direction))


def closer(req, tried, step):
    """More routes around those that climb most like what was asked, if none is near enough."""
    good = [(o, side) for side, job in tried.items() if not job.exception() for o in [job.result()]]
    good = sorted(((miss(o, req), side) for o, side in good if abs(o['distanceM']/req.km/1000-1) <= .15))[:4]
    if not good or good[0][0] <= NEAR:
        return []
    other = req.model_copy(update={'hills': 'steep' if tried[good[0][1]].result()['ascentM'] < req.ascent else 'flat'})
    jobs = [_pool.submit(to_a_side, *way) for _, side in good for way in ((req, int(side+step/2) % 360), (other, side))]
    try:
        return settle(jobs)
    except HTTPException:
        return []  # there are already some to show


@router.post('/plan')
def plan(req: Plan):
    req.start()
    wind = wind_at(req.points[0], req.depart) if req.depart and req.shape != 'points' else None
    with slot():
        if req.shape != 'points':
            # The engine cannot look for climbs: more directions are tried and the best one is chosen.
            ways_out = 8 if req.hills == 'any' and req.shape == 'loop' else 12 if req.km > 50 else 16
            first, wide = (wind['from']-75, 150) if wind else (0, 360)
            sides = [int(first+wide*i/ways_out+req.turn*11) % 360 for i in range(ways_out)]
            jobs = [_pool.submit(to_a_side, req, side) for side in sides]
        else:
            each = [req] if req.hills != 'custom' else [req.model_copy(update={'hills': h}) for h in ('any', 'flat', 'steep')]
            jobs = [_pool.submit(through, one, i) for one in each for i in range(3 if req.hills == 'any' else 4)]
        found = settle(jobs)
        if req.hills == 'custom' and req.shape != 'points' and req._until-time.monotonic() > BUDGET/2:
            found += closer(req, dict(zip(sides, jobs)), wide/ways_out)
    if req.shape == 'points' and req.back:
        found = [there_and_back(o) for o in found]
    if req.hills == 'custom' and req.km:  # a short route is an easy way to climb little
        found = [o for o in found if abs(o['distanceM']/req.km/1000-1) <= .15] or found
    # Point to point the engine already returns the best one first.
    ordered = req.shape != 'points' or req.hills != 'any'
    found = distinct(sorted(found, key=lambda o: cost(o, req)+(wind_cost(o, wind) if wind else 0)) if ordered else found)
    return {'options': found, 'wind': wind}


def kinds_of(option):
    kinds = []
    for section in option.sections:
        kinds += [section.kind]*(section.end-len(kinds))
    return kinds


def there_and_back(o):
    """The same way in reverse after arriving. One-way streets are not looked at on the way back."""
    track, kinds, sections = o['track'], kinds_of(Option(**o)), []
    for i, kind in enumerate(kinds+kinds[::-1], 1):
        if sections and sections[-1]['kind'] == kind:
            sections[-1]['end'] = i
        else:
            sections.append({'kind': kind, 'end': i})
    # A roundabout is entered by another side on the way back: its exit is not known.
    last = len(track)-1
    turns = o['turns']+[[2*last-i, 0] for i, leaves in reversed(o['turns']) if not leaves and i < last]
    track = track+track[-2::-1]
    return o | {'track': track, 'sections': sections, 'turns': turns, 'distanceM': o['distanceM']*2, 'ascentM': climb(track)}


def settle(jobs):
    """Whatever came out well; without anything, the reason in words."""
    found, reasons, broken = [], [], None
    for job in jobs:
        try:
            found.append(job.result())
        except NoRoute as exc:
            reasons.append(str(exc))
        except Exception as exc:
            broken = exc
    if found:
        return found
    if reasons:
        raise HTTPException(422, reasons[0])
    log.warning('route planner: %s', type(broken).__name__)
    if isinstance(broken, (TimeoutError, httpx.TimeoutException)):
        raise HTTPException(503, 'Esa ruta tarda demasiado en calcularse. Prueba con menos kilómetros.')
    raise HTTPException(503, 'El motor de rutas no responde. Vuelve a intentarlo en un momento.')


def nearest(points, place):
    return min(range(len(points)), key=lambda i: metres(points[i], place))


@router.post('/bend')
def bend(change: Bend):
    """Take a stretch of the route to another place. Only the surroundings of the grabbed point change."""
    change.request.start()
    covered(change.to)
    exits = dict(change.option.turns)
    points = [(*p, exits.get(i)) for i, p in enumerate(change.option.track)]
    if change.segment >= len(points):
        raise HTTPException(422, 'Ese tramo no es de esta ruta.')
    kinds, req, to, segment = kinds_of(change.option), change.request, (change.to.lat, change.to.lon), change.segment
    if req.back:  # only the way there is made again; grabbing the way back is grabbing the same place
        half = len(points)//2+1
        segment = segment if segment < half else len(points)-segment
        points, kinds = points[:half], kinds[:half-1]
    far = [0.0]
    for a, b in zip(points, points[1:]):
        far.append(far[-1]+metres(a, b))
    grab = min(far[segment], far[segment-1]+metres(points[segment-1], (change.grab.lat, change.grab.lon)))
    # Grabbing next to an earlier bend moves that bend.
    bends = [(i, b) for b in change.bends if abs(far[i := nearest(points, (b.lat, b.lon))]-grab) > SMALL_TURN/2]
    fixed = [i for i, _ in bends]+[nearest(points, w) for w in spots(req.points[1:] if req.shape == 'loop' else req.points[1:-1])]
    low = max([i for i in fixed if far[i] <= grab], default=0)
    high = min([i for i in fixed if far[i] > grab], default=len(points)-1)
    pulled = metres((change.grab.lat, change.grab.lon), to)
    wanted = spots(req.points)

    def redo(reach, other_way):
        start = max((i for i in range(low, high+1) if far[i] <= grab-reach), default=low)
        end = min((i for i in range(low, high+1) if far[i] >= grab+reach), default=high)
        first, last = (Point(lat=points[i][0], lon=points[i][1]) for i in (start, end))
        there, kinds_there = ask(req, [first, change.to])
        block = {}
        if other_way:  # leave by another road: close the one it came by, a little before the place
            back = next((p for p in reversed(there) if metres(p, there[-1]) >= BLOCK*2), None)
            if back is None:
                raise NoRoute(DEAD_END)
            block = {'nogos': f'{back[1]:.6f},{back[0]:.6f},{BLOCK}'}
        away, kinds_away = ask(req, [change.to, last], **block)
        # The ends of the new stretch are the points it hangs from.
        new = [points[start], *there[1:], *away[1:-1], points[end]]
        o = option(points[:start]+new+points[end+1:], kinds[:start]+kinds_there+kinds_away+kinds[end:], wanted)
        spot = there[-1][:2]
        if metres(o['track'][nearest(o['track'], spot)], spot) > BLOCK:
            raise NoRoute(DEAD_END)  # it was in and out by the same way, and that has been cut
        return o, {'lat': spot[0], 'lon': spot[1]}, far[end]-far[start]

    def effort(result):
        # The metres of the old route it takes away count too: the rest should stay as it was.
        o, _, replaced = result
        return replaced/2+o['distanceM']*(1+(o['repeatedPct']*2+(o['shares'].get('main', 0)*3 if req.avoid else 0))/100)
    with slot():
        found = settle([_pool.submit(redo, reach, other) for reach in (pulled+100, pulled*2+200, pulled*4+400) for other in (False, True)])
    best, spot, _ = min(found, key=effort)
    bends = [b.model_dump() for _, b in bends]+[spot]
    return {'option': there_and_back(best) if req.back else best, 'bends': bends}
