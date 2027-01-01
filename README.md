# Aryama AI

Aryama is a personal AI workspace for chats, focused Spaces, and persistent memory. The API and background worker run on Python and FastAPI in `backend/`. The frontend uses React 19 and TypeScript in `frontend/`.

See the [architecture guide](ARCHITECTURE.md) for runtime boundaries, persistence and background processing.

## What’s included

- Spaces with project instructions, reference files, notes, URL sources, GitHub sources, PDF/image OCR, and Space-scoped progress tracking with revision-based rollback
- Streaming chat with model selection, attachments, history, prompt editing, temporary chats, and branch switching
- Web retrieval, generative UI, and isolated Python execution
- Persistent memory with account and Space controls, saved facts, and conflict resolution

## Local setup

You need Docker with Compose, PostgreSQL with `pgvector`, Redis or Valkey, and a Gemini API key. File storage can use a local Docker volume or an S3-compatible bucket. See [DEPLOYMENT.md](DEPLOYMENT.md) for the cloud setup.

From the repository root:

```bash
cp -n backend/.env.example backend/.env
```

Configure `DATABASE_URL`, `REDIS_URL`, `GEMINI_API_KEY`, and `JWT_SECRET` in `backend/.env`. Keep `STORAGE_DRIVER=local` for the Docker volume, or set `STORAGE_DRIVER=s3` with the corresponding `S3_*` settings. Start the full stack with:

```bash
docker compose up --build
```

Local Compose uses Bubblewrap by default. Set `ARYAMA_SANDBOX_BACKEND=vercel` for both services with configured Vercel Sandbox credentials and snapshot. See [sandbox limits](ARCHITECTURE.md#1-sandbox-filesystem).

Use `docker compose up` on subsequent runs when dependencies and source files are unchanged. The root [docker-compose.yml](docker-compose.yml) runs a one-shot `migrate` command before `api`, `worker`, and `frontend`. The backend services use the database, Redis and storage settings in `backend/.env`, and default to `CODE_EXEC_BACKEND=bwrap`. The [local backend image](backend/Dockerfile.local) includes Bubblewrap, Poppler and headless LibreOffice.

Open [the workspace](http://localhost:5173) or [the API docs](http://localhost:8000/docs). For cloud hosting on Render + Vercel Sandbox, see [DEPLOYMENT.md](DEPLOYMENT.md).

### Local private uploads

With `STORAGE_DRIVER=local`, Compose shares `/app/private_uploads` between the API and worker through a dedicated private volume. Use that default path in Compose. If you configure a different `PRIVATE_UPLOADS_DIR`, mount shared storage at the same path in both services.

When upgrading an existing local-storage installation, pause uploads and stop the worker and API before Compose recreates either container. Check the configured private upload path in both old containers. Save any files to a private location and keep their relative paths, which are referenced by the database. For the default path, the commands below export the old API's files and restore them into the shared volume before starting the services.

```bash
docker compose stop worker api
backup_dir=$(mktemp -d)
docker cp "$(docker compose ps -a -q api):/app/private_uploads/." - > "$backup_dir/private-uploads.tar"
tar -tf "$backup_dir/private-uploads.tar"
docker compose run --rm --no-deps -T api tar --no-same-owner -xf - -C /app/private_uploads < "$backup_dir/private-uploads.tar"
docker compose up --build
```

If the old worker also holds files, back them up separately and reconcile any duplicate paths before restoring. Verify an existing authenticated download and a newly indexed upload before discarding the backup. This procedure applies to local disk storage.

## Checks

```bash
npm run build
npm run typecheck
npm run lint
npm test
```

`npm test` runs the Python evals and the frontend Vitest suite. Point database-backed evals at dedicated PostgreSQL and Redis test resources and apply migrations first. The live Gemini evaluation is opt-in. Install the locked development requirements before running mypy and pytest. See the [backend README](./backend/README.md) for settings and test details.
