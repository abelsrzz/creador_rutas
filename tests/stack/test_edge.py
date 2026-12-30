"""What a stranger meets, against the running containers (scripts/test-stack.sh)."""
import socket
import subprocess
from collections import Counter

import httpx
import pytest

URL = 'http://127.0.0.1:18087'
PLACE = {'text': 'ab'}  # too short: refused before anyone outside is asked


def call(method='GET', path='/', visitor='203.0.113.1', **extra):
    headers = {'Host': 'localhost', 'X-Forwarded-For': visitor} | extra.pop('headers', {})
    return httpx.request(method, URL+path, headers=headers, timeout=10, **extra)


def test_the_page_and_its_policy():
    got = call()
    assert got.status_code == 200 and 'Creador de rutas' in got.text and got.headers['server'] == 'nginx'
    policy = got.headers['content-security-policy']
    assert "default-src 'none'" in policy and "script-src 'self';" in policy and 'unsafe' not in policy
    for name in ('x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy'):
        assert name in got.headers
    assert got.headers['cache-control'] == 'no-cache'
    assert call('POST', '/api/places', json=PLACE).headers['cache-control'] == 'no-store'


@pytest.mark.parametrize('method,path,status', [
    ('GET', '/api/docs', 404), ('GET', '/api/health', 404), ('GET', '/openapi.json', 404), ('GET', '/.env', 404), ('GET', '/../../etc/passwd', 400),
    ('GET', '/api/plan', 403), ('POST', '/', 403), ('POST', '/api/visit', 404)])
def test_nothing_else_is_open(method, path, status):
    if '..' in path:  # httpx tidies the address
        with socket.create_connection(('127.0.0.1', 18087), 5) as s:
            s.sendall(f'{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'.encode())
            assert f' {status} '.encode() in s.recv(100)
    else:
        assert call(method, path, '203.0.113.2').status_code == status


def test_another_name_is_not_answered():
    with pytest.raises(httpx.RemoteProtocolError):
        call(headers={'Host': 'evil.example'})


def test_only_the_proxy_is_answered():
    """From another container, whatever it says about itself."""
    got = subprocess.run(['docker', 'run', '--rm', '--network', 'creador-rutas-test_edge', 'nginxinc/nginx-unprivileged:stable-alpine', 'wget', '-qO-', '-T', '5',
                          '--header', 'Host: localhost', '--header', 'X-Forwarded-For: 127.0.0.1', 'http://web:8080/'], capture_output=True, text=True)
    assert got.returncode and 'Creador' not in got.stdout


def test_big_bodies_are_refused_also_without_a_length():
    big = b'x'*3_500_000
    assert call('POST', '/api/bend', '203.0.113.3', content=big).status_code == 413
    assert call('POST', '/api/bend', '203.0.113.3', content=(big[i:i+100_000] for i in range(0, len(big), 100_000))).status_code == 413
    assert call('POST', '/api/places', '203.0.113.3', content=b'x'*9000).status_code == 413


def calculations(addresses):
    return Counter(call('POST', '/api/plan', a, json={}).status_code for a in addresses)


def test_each_visitor_has_a_limit_and_cannot_hide():
    # Through Cloudflare the visitor comes before its address; what the visitor made up comes first.
    seen = calculations(f'10.9.{i}.1, 203.0.113.9, 172.64.0.{i}' for i in range(12))
    assert seen[422] in (7, 8) and seen[429] == 12-seen[422]
    assert 'Espera' in call('POST', '/api/plan', '203.0.113.9', json={}).json()['detail']
    assert call('POST', '/api/plan', '203.0.113.10', json={}).status_code == 422
    # A whole /64 is one visitor.
    assert calculations(f'2001:db8:1:2:{i}:1:1:1' for i in range(1, 13))[429] >= 4


def test_the_engine_understands_every_profile():
    """A wrong word in the template only shows when a profile is used. No map is needed for that."""
    ask = '''
import itertools, urllib.error, urllib.request
for p in itertools.product(('run', 'road', 'mtb', 'gravel', 'hike', 'walk'), '01', ('any', 'flat', 'steep'), ('any', 'paved', 'dirt')):
    if p[3] != 'any' and p[0] not in ('run', 'walk'):
        continue
    data = f"lonlats=-30.1,50.1|-30.2,50.2&profile={'-'.join(p)}&alternativeidx=0&format=geojson".encode()
    try:
        urllib.request.urlopen('http://brouter:17777/brouter', data, timeout=10)
    except urllib.error.HTTPError as exc:
        text = exc.read().decode()
        assert 'not found' in text, (p, text[:300])
    else:
        raise SystemExit(f'{p}: a route in the middle of the sea')
'''
    got = subprocess.run(['docker', 'exec', '-i', 'creador-rutas-test-app-1', 'python', '-'], input=ask, capture_output=True, text=True, timeout=90)
    assert got.returncode == 0, got.stderr[-600:]
