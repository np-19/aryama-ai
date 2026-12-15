# Aryama AI backend

Aryama’s backend is a FastAPI application with asynchronous SQLAlchemy persistence, model-provider adapters, chat and Space APIs, and a separate Redis-backed memory worker. PostgreSQL with pgvector stores signed-in data and searchable document and memory embeddings. MongoDB stores guest sessions. Redis queues background memory work.

## Requirements

- Python 3.12+
- Docker Compose, or compatible PostgreSQL with pgvector, MongoDB, and Redis services
- A Gemini API key for the required default provider configuration

## Local setup

From the repository root:

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Set `GEMINI_API_KEY` and a private `JWT_SECRET` in `backend/.env`. The example `DATABASE_URL` matches the local Postgres credentials in `docker-compose.yml`.

Start the full development stack from the repository root with `npm run dev`. It starts the database containers, API, memory worker, and frontend. To run backend processes separately after the services are available:

```bash
cd backend
PYTHONPATH=. .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

In a second terminal:

```bash
cd backend
PYTHONPATH=. .venv/bin/python -m app.workers.memory_worker
```

The API health endpoint is `GET /health`; the generated OpenAPI documentation is available at `/docs` on the API host.

## Configuration

Settings are loaded from `backend/.env`; see `.env.example` for the supported environment variables. `GEMINI_API_KEY` is required by the current settings model. Other provider keys, search credentials, Cloudflare embeddings, and R2 storage are optional. Personal provider connections require `INTEGRATIONS_ENCRYPTION_KEY`, a standard Base64-encoded 32-byte key. For a hosted installation, configure `FRONTEND_URL`, use a private bucket for R2, and leave `INTEGRATIONS_ALLOW_LOCAL=false` unless local custom endpoints are specifically needed.

With R2 unset, uploaded files use local storage under `backend/private_uploads`. Provide all four `R2_*` settings together to enable R2 for signed-in originals; partial configuration is rejected.

## Main API areas

All application API routes use the `/api` prefix:

- `/api/auth` — registration, login, refresh, logout, and current-user lookup
- `/api/chat` — model list, streamed chat, sessions, search, usage, and attachments
- `/api/spaces` — Space CRUD and Space file uploads
- `/api/memory` — memory facts, settings, and conflict resolution
- `/api/integrations` — signed-in users’ provider connections
- `/api/code/run` — authenticated code execution

Chat streaming uses `POST /api/chat/stream` with multipart form data and Server-Sent Events. See the route definitions in `app/api/` and the OpenAPI UI for request and response schemas.

## Tests

Run the backend's compact suite from `backend/` with:

```bash
PYTHONPATH=. .venv/bin/pytest evals/test_suite.py
```

Run all backend eval tests with:

```bash
PYTHONPATH=. .venv/bin/pytest evals/
```

The full suite may require configured services for database-backed cases. Frontend lint, build, tests, and contrast checks are documented in [`../frontend/README.md`](../frontend/README.md).
