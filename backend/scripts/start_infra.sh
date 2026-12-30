#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "Ensuring Postgres, Mongo, and Redis containers are up..."
docker compose -f "$BACKEND_DIR/docker-compose.yml" up -d --wait --wait-timeout 60
