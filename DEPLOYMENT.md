# Cloud Deployment Guide (Free Tier, No Credit Card)

Aryama AI can run across a split free-tier stack without a credit card while keeping all features (chat, SSE streaming, Spaces, RAG/pgvector, memory, OCR, PDF visual inspection, Office previews/visuals, and isolated Python execution).

> **Why Vercel Sandbox and Direct Mode are used in the cloud:** Managed container PaaS hosts (Render, Railway) block nested Linux user/mount namespaces (`CLONE_NEWUSER`) at the host kernel/seccomp layer, so `bwrap --unshare-all` cannot run inside those containers. Setting `CODE_EXEC_BACKEND=vercel` and `OFFICE_PREVIEW_MODE=direct` routes Python execution and LibreOffice visual rendering (`mode="visual"`) to Vercel Sandbox microVMs while keeping local `bwrap` as the default for local Linux or full VM hosts.

## Release order

1. Back up PostgreSQL and private storage together. Drain or stop previous workers before switching writers. Old workers can consume jobs without enforcing their requested revision.
2. Run `python -m app.db.migrate` from the new API image with the target database settings. The command serializes upgrades via PostgreSQL advisory lock, runs the existing schema and data backfill once as version 1, and records successful versions in the same transaction (and exits immediately via a read-only fast path once already at the latest version). Schedule the first upgrade for low traffic because DDL can wait for readers. Compose runs this as the one-shot `migrate` service, and `Dockerfile.api` / `Dockerfile.worker` automatically run `python -m app.db.migrate` before `exec`ing the API or worker process.
3. Start the API and worker only after the command succeeds. Both require the exact version sequence. Check API and worker `/health`, then worker `/ready` for Redis connectivity when the health server is enabled. If migration fails, inspect the original error, correct it and retry. A failed transaction records no version. On Render, keep the Docker Command override unset (or include `python -m app.db.migrate && exec ...`).
4. To roll back, stop the new writers. Use the previous image only with a compatible schema. Restore the coordinated backup if incompatible. This baseline keeps existing storage keys and the legacy Redis importer. Future changes append a migration to `app/db/schema.py` and require a compatibility review before rollback.

Legacy queue entries with invalid envelopes go to the Redis set `<queue-key>:invalid`. Restrict access like the source queues. Revisionless source jobs are acknowledged without fetching. Once the queue drains, maintenance republishes committed queued or interrupted requests from PostgreSQL. Do not purge pending rows or storage during rollout.

## Architecture

| Role | Provider | Container / Target |
| --- | --- | --- |
| Frontend SPA | Cloudflare Pages | `frontend/` (`npm run build`, output `dist`) |
| FastAPI API + Poppler | Render Free Web Service | `backend/Dockerfile.api` |
| Background Worker | Render Free Web Service (2nd service, wake-on-enqueue) | `backend/Dockerfile.worker` |
| Python Sandbox + LibreOffice Visuals | Vercel Sandbox Hobby (custom snapshot) | `CODE_EXEC_BACKEND=vercel` |
| PostgreSQL + pgvector | Neon Free | `DATABASE_URL` |
| Redis / BullMQ | Aiven for Valkey Free | `REDIS_URL` |
| Private File Storage | Railway Storage Buckets | `STORAGE_DRIVER=s3` |
| Embeddings | Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` |
| Primary LLM | Google AI Studio (Gemini) | `GEMINI_API_KEY` |

Provision **Aiven for Valkey** first (its free tier assigns a region automatically), then pick the closest region on Neon, Railway, and Render.

> **ClawCloud Run discontinuation & Render Free 750h pool:** ClawCloud Run discontinued its container platform in May 2026. Running the API and Background Worker as two separate **Render Free Web Services** keeps PDF/OCR memory isolated in its own 512 MB container while staying card-free. Both services share Render's **750 free instance hours/month** workspace pool and spin down after 15 minutes of inactivity — do **not** attach a 24/7 uptime pinger. Instead, `Dockerfile.worker` exposes `/health` on `$PORT` (`WORKER_HEALTH_SERVER=true`) and the API wakes the worker automatically via `WORKER_WAKE_URL` on startup and job enqueue.

> **Railway Free plan note:** Railway gives a one-time \$5 trial credit for 30 days, then drops to **\$1/month** on the ongoing Free plan. That \$1/month easily covers Railway Storage Buckets (\$0.015/GB-month, free API ops, free egress, up to 10 GB on Free), so keep your Railway Free account reserved for storage.

> **Plugging in another Python sandbox SDK:** All sandbox staging, output/size validation, and plot routing live in [code_executor.py](backend/app/tools/code_executor.py), while provider drivers live in [sandbox_backends.py](backend/app/tools/sandbox_backends.py). Implement `SandboxDriver` and register it with `register_sandbox_driver(...)` to add another provider without duplicating guardrails.

## Environment Variables

### 1. Frontend (Cloudflare Pages)
- Build command: `npm ci && npm run build` (root directory: `frontend`)
- Output directory: `dist`
- `VITE_API_BASE_URL=https://<your-api-host>`

### 2. API Service (Render Free Web Service · `backend/Dockerfile.api`)
Set Root Directory to `backend`, Dockerfile Path to `Dockerfile.api`, and Health Check Path to `/health`.
- `ENV=production`
- `FRONTEND_URL=https://<your-site>.pages.dev`
- `COOKIE_SAMESITE=none`
- `COOKIE_SECURE=true`
- `JWT_SECRET=<32+ byte random secret>`
- `INTEGRATIONS_ENCRYPTION_KEY=<base64 32-byte random key>`
- `DATABASE_URL=<Neon postgresql://...sslmode=require>`
- `DB_POOL_SIZE=3`
- `DB_MAX_OVERFLOW=5`
- `REDIS_URL=<Aiven Valkey rediss://...>`
- `STORAGE_DRIVER=s3`
- `S3_ENDPOINT_URL=https://t3.storageapi.dev`
- `S3_REGION=auto`
- `S3_BUCKET=<railway-bucket-name>`
- `S3_ACCESS_KEY_ID=<railway-bucket-access-key>`
- `S3_SECRET_ACCESS_KEY=<railway-bucket-secret-key>`
- `S3_ADDRESSING_STYLE=virtual`
- `DEFAULT_USER_STORAGE_QUOTA_MB=500`
- `DEFAULT_USER_MAX_FILES=500`
- `OFFICE_PREVIEW_MODE=direct`
- `CODE_EXEC_BACKEND=vercel`
- `VERCEL_TOKEN=<vercel-access-token>` (or `VERCEL_OIDC_TOKEN`)
- `VERCEL_TEAM_ID=<vercel-team-id>`
- `VERCEL_PROJECT_ID=<vercel-project-id>`
- `VERCEL_SANDBOX_REGION=bom1` (Mumbai) or `sin1` (Singapore)
- `VERCEL_SANDBOX_SNAPSHOT=<snapshot-id>`
- `GEMINI_API_KEY=<gemini-api-key>`
- `CLOUDFLARE_ACCOUNT_ID=<cf-account-id>`
- `CLOUDFLARE_API_TOKEN=<cf-api-token>`
- `WORKER_WAKE_URL=https://<your-worker-service>.onrender.com/health`
- `GITHUB_SNAPSHOT_MAX_TARBALL_MB=50` *(optional; API service only)*
- `GITHUB_SNAPSHOT_MAX_EXTRACTED_MB=100` *(optional; API service only)*
- `GITHUB_SNAPSHOT_MAX_FILES=10000` *(optional; API service only)*
- `GITHUB_SNAPSHOT_MAX_CACHE_MB=250` *(optional; API service only)*
- `GITHUB_SNAPSHOT_TTL_SECONDS=3600` *(optional; API service only)*

### 3. Background Worker (2nd Render Free Web Service · `backend/Dockerfile.worker`)
Set Root Directory to `backend`, Dockerfile Path to `Dockerfile.worker`, and Health Check Path to `/health`.
Share the same `DATABASE_URL`, `DB_POOL_SIZE=3`, `DB_MAX_OVERFLOW=5`, `REDIS_URL`, `STORAGE_DRIVER` / `S3_*`, `OFFICE_PREVIEW_MODE=direct`, `GEMINI_API_KEY`, `CLOUDFLARE_*`, `JWT_SECRET`, and `INTEGRATIONS_ENCRYPTION_KEY` as the API service, plus:
- `ENV=production`
- `WORKER_HEALTH_SERVER=true`
- `SPACE_FILE_INDEX_CONCURRENCY=1`

### 4. Vercel Sandbox Custom Snapshot (Python + LibreOffice Visuals)
To support `read_space_source(mode="visual")` on `.docx`, `.xlsx`, and `.pptx` files inside Vercel Sandbox, build a custom snapshot once using [build_vercel_snapshot.py](backend/scripts/build_vercel_snapshot.py) with your Vercel credentials set in `backend/.env`:

```bash
cd backend && PYTHONPATH=. .venv/bin/python scripts/build_vercel_snapshot.py
```

Then set `VERCEL_SANDBOX_SNAPSHOT=<snapshot-id>` on the API service.
