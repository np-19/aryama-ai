#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
PYTHON="$BACKEND_DIR/.venv/bin/python"
export ARYAMA_BACKEND_PORT="${ARYAMA_BACKEND_PORT:-8000}"
backend_port="$ARYAMA_BACKEND_PORT"
frontend_port="${ARYAMA_FRONTEND_PORT:-5173}"

api_args=(--reload)
frontend_args=()
if [[ "${1:-}" == "--production" ]]; then
  export ENV=production
  api_args=()
  frontend_args=(preview)
fi

if [[ ! -x "$PYTHON" ]]; then
  echo "Set up backend/.venv as described in README.md." >&2
  exit 1
fi

pids=()
cleanup() {
  trap - EXIT
  if (( ${#pids[@]} )); then
    trap 'kill -KILL "${pids[@]}" 2>/dev/null || true; exit 130' INT TERM
    kill -TERM "${pids[@]}" 2>/dev/null || true
    local deadline=$((SECONDS + 5))
    while (( SECONDS < deadline )); do
      local alive=()
      local pid
      for pid in "${pids[@]}"; do
        if kill -0 "$pid" 2>/dev/null; then
          alive+=("$pid")
        fi
      done
      if (( ${#alive[@]} == 0 )); then
        break
      fi
      sleep 0.2
    done
    local remaining=()
    local pid
    for pid in "${pids[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then
        remaining+=("$pid")
      fi
    done
    if (( ${#remaining[@]} )); then
      kill -KILL "${remaining[@]}" 2>/dev/null || true
    fi
    wait "${pids[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if (( ${#frontend_args[@]} )); then
  (
    cd "$FRONTEND_DIR"
    exec node --max-old-space-size=4096 node_modules/vite/bin/vite.js build
  ) &
  pids+=("$!")
  wait "${pids[0]}"
  pids=()
fi

bash "$BACKEND_DIR/scripts/start_infra.sh"
(
  cd "$BACKEND_DIR"
  exec "$PYTHON" -m uvicorn app.main:app --host 0.0.0.0 --port "$backend_port" "${api_args[@]}"
) &
pids+=("$!")

# Start consumers after the API finishes applying its startup migrations.
"$PYTHON" - "$backend_port" "${pids[0]}" <<'PY'
import os
import sys
import time
import urllib.error
import urllib.request

port, pid = sys.argv[1:]
deadline = time.monotonic() + 60
while time.monotonic() < deadline:
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        sys.exit("The Python API exited before startup completed.")
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1) as response:
            if response.status == 200:
                break
    except (urllib.error.URLError, TimeoutError):
        time.sleep(0.25)
else:
    sys.exit("Timed out waiting for the Python API.")
PY

(
  cd "$BACKEND_DIR"
  exec "$PYTHON" -m app.workers.memory_worker
) &
pids+=("$!")

(
  cd "$FRONTEND_DIR"
  exec node node_modules/vite/bin/vite.js "${frontend_args[@]}" --host 0.0.0.0 --port "$frontend_port" --strictPort
) &
pids+=("$!")

wait -n "${pids[@]}"
