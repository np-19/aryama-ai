# Aryama AI

Aryama is a personal AI workspace for chats, focused Spaces, and persistent memory. The web app is a React single-page application; the API and background memory worker run in Python.

## What’s included

- **Spaces** for organizing chats, attaching reference files, and setting instructions for a project.
- **Chats** for browsing and resuming conversation history, including temporary chats where available.
- **Streaming assistant** with configured language models, file and image attachments, web retrieval, and code execution tools.
- **Memory controls** for managing saved facts and reviewing conflicts.
- **Responsive workspace** with a single navigation sidebar, theme settings, and chat inspector.

## Requirements

- Node.js and npm
- Python 3.12+
- Docker Compose
- A configured Gemini API key (the backend currently requires `GEMINI_API_KEY` at startup)

## Local setup

1. Install the frontend dependencies:

   ```bash
   cd frontend
   npm install
   cd ..
   ```

2. Create backend configuration and install Python dependencies:

   ```bash
   cd backend
   python -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   cp .env.example .env
   ```

   Set `GEMINI_API_KEY` in `backend/.env`. Set a private, random `JWT_SECRET` before exposing the app beyond local development. The example database URL matches the credentials in `backend/docker-compose.yml`.

3. Start Aryama from the repository root:

   ```bash
   npm run dev
   ```

   This starts PostgreSQL, MongoDB, and Redis with Docker Compose, then launches the FastAPI API, memory worker, and Vite frontend. Open [http://localhost:5173](http://localhost:5173). The API listens on port `8000`; its OpenAPI UI is at [http://localhost:8000/docs](http://localhost:8000/docs).

For an already configured backend, start only the frontend with `npm run dev:frontend`. Other root scripts are listed in [`package.json`](./package.json).

## Configuration

- Backend settings are read from `backend/.env`; the full starter list is in [`backend/.env.example`](./backend/.env.example).
- Frontend `VITE_API_BASE_URL` is optional for the Vite development proxy; see [`frontend/.env.example`](./frontend/.env.example).
- Provider integrations and R2 attachment storage are optional. See [`backend/README.md`](./backend/README.md) for their relevant settings.

## Project layout

```text
backend/      FastAPI routes, providers, tools, persistence, and memory worker
frontend/     React app, UI components, hooks, styles, and frontend checks
docs/         Local-only design notes (excluded by .gitignore)
dev.sh        Starts local infrastructure and development processes
prod.sh       Builds the frontend and starts the local production processes
```

## Checks

From the repository root:

```bash
npm run lint
npm run build
npm test
```

`npm test` runs the backend's `evals/test_suite.py`; additional backend evals live in `backend/evals/`. Frontend tests can be run with `cd frontend && npm test`; the theme contrast audit is `cd frontend && npm run check:contrast`.
