# Aryama AI

Aryama is a personal AI workspace for chats, focused Spaces, and persistent memory. The API and background worker run on Python and FastAPI in `backend/`. The frontend uses React 19 and TypeScript in `frontend/`.

See the [architecture guide](ARCHITECTURE.md) for runtime boundaries, persistence and background processing.

## What’s included

- Spaces with project instructions, reference files, notes, URL sources, GitHub sources, PDF/image OCR, and Space-scoped progress tracking with revision-based rollback
- Streaming chat with model selection, attachments, history, prompt editing, temporary chats, and branch switching
- Web retrieval, generative UI, and isolated Python execution
- Persistent memory with account and Space controls, saved facts, and conflict resolution

## Local setup

You need Python 3.12+, Node.js 24+, npm, Docker Compose, and a Gemini API key. The Python execution tool requires Linux and `bwrap` (bubblewrap). Install Poppler for PDF page inspection and headless LibreOffice for Office visual previews. See the [code workspace](ARCHITECTURE.md#7-hybrid-code-execution-and-file-inspection) for staged inputs and private downloads.

From the repository root:

```bash
npm --prefix frontend ci
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
cp -n backend/.env.example backend/.env
```

Set `GEMINI_API_KEY` and a private `JWT_SECRET` in `backend/.env`. The sample database connection matches the Compose services. Uploads default to local disk. See [private storage setup](backend/README.md#private-upload-storage) for S3-compatible buckets and migration steps.

```bash
npm run dev
```

The launcher starts PostgreSQL with pgvector and Redis, then runs FastAPI with reload, the worker for memory, source sync, file indexing and embedding recovery, and the Vite frontend. Open [the workspace](http://localhost:5173) or [the API docs](http://localhost:8000/docs).

`npm start` builds and serves the frontend and runs FastAPI in production mode. The individual `dev:backend`, `dev:worker`, and `dev:frontend` scripts run each process separately. Start the infrastructure first when using the individual scripts. `npm run db:migrate` applies the same PostgreSQL migrations that run on API startup.

## Checks

```bash
npm run build
npm run typecheck
npm run lint
npm test
```

`npm test` runs the Python evals and the frontend Vitest suite. Point database-backed evals at dedicated PostgreSQL and Redis test resources and apply migrations first. Some evals use live provider configuration. See the [backend README](./backend/README.md) for settings and test details.
