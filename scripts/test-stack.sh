#!/bin/sh
# Starts the containers on this machine, as in production, ready for tests/stack and web/e2e.
set -eu
cd "$(dirname "$0")/.."
export DOMAIN=localhost BIND_IP=127.0.0.1 COMPOSE_PROJECT_NAME=creador-rutas-test RELEASE=test
[ "${1:-up}" = down ] && exec docker compose down -v
docker compose build -q
docker compose up --no-start
# What this machine looks like from the container.
PROXY_IP=$(docker network inspect creador-rutas-test_edge --format '{{(index .IPAM.Config 0).Gateway}}')
export PROXY_IP
docker compose up -d --no-build --wait
