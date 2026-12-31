# Aryama AI

Aryama is a personal AI workspace for chats, focused Spaces, and persistent memory. The API and background worker run on Python and FastAPI in `backend/`. The frontend uses React 19 and TypeScript in `frontend/`.

See the [architecture guide](ARCHITECTURE.md) for runtime boundaries, persistence and background processing.

## What’s included

- Spaces with project instructions, reference files, notes, URL sources, GitHub sources, PDF/image OCR, and Space-scoped progress tracking with revision-based rollback
- Streaming chat with model selection, attachments, history, prompt editing, temporary chats, and branch switching
- Web retrieval, generative UI, and isolated Python execution
- Persistent memory with account and Space controls, saved facts, and conflict resolution

## Local setup

You need Docker with Compose, cloud PostgreSQL (with `pgvector`), Redis/Valkey, S3-compatible storage, and a Gemini API key (see [DEPLOYMENT.md](DEPLOYMENT.md) for the free-tier cloud setup).

From the repository root:

```bash
cp -n backend/.env.example backend/.env
```

Configure `DATABASE_URL`, `REDIS_URL`, `STORAGE_DRIVER=s3` (with `S3_*`), `GEMINI_API_KEY`, and `JWT_SECRET` in `backend/.env`. Then start the full stack locally with one command:

```bash
docker compose up --build
```

Local Compose uses Bubblewrap by default. Set `ARYAMA_SANDBOX_BACKEND=vercel` for both services with configured Vercel Sandbox credentials and snapshot. See [sandbox limits](ARCHITECTURE.md#1-sandbox-filesystem).

Use `docker compose up` on subsequent runs when no dependencies or source files changed. Root [docker-compose.yml](docker-compose.yml) builds three production-like containers (`api`, `worker`, `frontend`), connects them to your cloud DB/Redis/S3 from `backend/.env`, and defaults to `CODE_EXEC_BACKEND=bwrap` locally (with Bubblewrap, Poppler, and headless LibreOffice baked into [backend/Dockerfile.local](backend/Dockerfile.local)).

Open [the workspace](http://localhost:5173) or [the API docs](http://localhost:8000/docs). For cloud hosting on Render + Vercel Sandbox, see [DEPLOYMENT.md](DEPLOYMENT.md).

## Checks

```bash
npm run build
npm run typecheck
npm run lint
npm test
```

`npm test` runs the Python evals and the frontend Vitest suite. Point database-backed evals at dedicated PostgreSQL and Redis test resources and apply migrations first. Some evals use live provider configuration. See the [backend README](./backend/README.md) for settings and test details.
