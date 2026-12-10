#!/usr/bin/env bash
set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"

# Clean up processes on Ctrl+C or script exit
cleanup() {
  echo ""
  echo "Shutting down servers..."
  trap - SIGINT SIGTERM EXIT
  kill 0 2>/dev/null || true
  exit 0
}
trap cleanup SIGINT SIGTERM EXIT

echo "==========================================================="
echo "  🚀 Starting Aryama AI Workspace [DEV MODE]"
echo "  Databases: PostgreSQL 16 (5432) + MongoDB 7 (27017) + Redis 7 (6379)"
echo "  Backend:   http://localhost:8000 (FastAPI + pgvector)"
echo "  Worker:    Background Memory Worker (Redis Queue)"
echo "  Frontend:  http://localhost:5173 (React 19 + Vite)"
echo "==========================================================="

# Ensure Docker database containers are running
bash "$BACKEND_DIR/scripts/start_infra.sh"

# 1. Start Python FastAPI Backend with reload
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
) &

# 2. Start Asynchronous Memory Worker (Redis Queue consumer)
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. .venv/bin/python -m app.workers.memory_worker
) &

# 3. Start React Frontend Dev Server
(
  cd "$FRONTEND_DIR"
  npm run dev -- --host 0.0.0.0 --port 5173
) &

# Wait for all processes
wait
