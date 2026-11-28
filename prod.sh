#!/usr/bin/env bash
set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"

cleanup() {
  echo ""
  echo "Shutting down production servers..."
  trap - SIGINT SIGTERM EXIT
  kill 0 2>/dev/null || true
  exit 0
}
trap cleanup SIGINT SIGTERM EXIT

echo "==========================================================="
echo "  🚀 Starting Aryama AI Workspace [PRODUCTION MODE]"
echo "==========================================================="

# Ensure Docker database containers are running
bash "$BACKEND_DIR/scripts/start_infra.sh"

# 1. Build Frontend Production Assets
echo "[1/3] Building frontend production bundle..."
(cd "$FRONTEND_DIR" && npm run build)

# 2. Start Production Python Backend (no reload)
echo "[2/4] Launching production FastAPI backend on port 8000..."
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
) &

# 3. Start Asynchronous Memory Worker (Redis Queue consumer)
echo "[3/4] Launching background memory worker..."
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. .venv/bin/python -m app.workers.memory_worker
) &

# 4. Serve Frontend Production Build
echo "[4/4] Serving frontend production build on port 5173..."
(
  cd "$FRONTEND_DIR"
  npm run preview -- --host 0.0.0.0 --port 5173
) &

# Wait for both processes
wait
