# Cloud Deployment Guide (Free Tier, No Credit Card)

Aryama AI can run across a split free-tier stack without a credit card while keeping all features (chat, SSE streaming, Spaces, RAG/pgvector, memory, OCR, PDF visual inspection, Office previews/visuals, and isolated Python execution).

> **Why E2B / Gotenberg / Direct Mode are used in the cloud:** Managed container PaaS hosts (Render, Railway, ClawCloud Run) block nested Linux user/mount namespaces (`CLONE_NEWUSER`) at the host kernel/seccomp layer, so `bwrap --unshare-all` cannot run inside those containers. Setting `CODE_EXEC_BACKEND=e2b`, `OFFICE_PREVIEW_MODE=direct`, and `GOTENBERG_URL` routes Python execution and Office rendering to cloud-compatible backends while keeping local `bwrap` as the default for local Linux or full VM hosts.

## Architecture

| Role | Provider | Container / Target |
| --- | --- | --- |
| Frontend SPA | Cloudflare Pages | `frontend/` (`npm run build`, output `dist`) |
| FastAPI API + Poppler | Render Free Web Service | `backend/Dockerfile.api` |
| Background Worker | Railway Free Plan (1 service) | `backend/Dockerfile.worker` |
| LibreOffice Visuals | ClawCloud Run | `gotenberg/gotenberg:8` |
| Python Code Sandbox | E2B Hobby | `CODE_EXEC_BACKEND=e2b` |
| PostgreSQL + pgvector | Neon Free | `DATABASE_URL` |
| Redis / BullMQ | Aiven for Valkey Free | `REDIS_URL` |
| Private File Storage | Backblaze B2 (10 GB free) | `STORAGE_DRIVER=s3` |
| Embeddings | Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` |
| Primary LLM | Google AI Studio (Gemini) | `GEMINI_API_KEY` |

Provision **Aiven for Valkey** first (its free tier assigns a region automatically), then pick the closest region on Neon, Render, Railway, and ClawCloud Run.

> **Plugging in another Python sandbox SDK:** All sandbox staging, output/size validation, and plot routing live in [code_executor.py](backend/app/tools/code_executor.py), while provider drivers live in [sandbox_backends.py](backend/app/tools/sandbox_backends.py). Implement `SandboxDriver` and register it with `register_sandbox_driver(...)` to add Vercel Sandbox, Daytona, Blaxel, or Modal without duplicating guardrails.

## Environment Variables

### 1. Frontend (Cloudflare Pages)
- Build command: `npm ci && npm run build` (root directory: `frontend`)
- Output directory: `dist`
- `VITE_API_BASE_URL=https://<your-render-api>.onrender.com`

### 2. API Service (Render Free · `backend/Dockerfile.api`)
Set Root Directory to `backend` and Dockerfile Path to `Dockerfile.api`.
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
- `S3_ENDPOINT_URL=https://s3.<region>.backblazeb2.com`
- `S3_REGION=<b2-region>`
- `S3_BUCKET=<bucket-name>`
- `S3_ACCESS_KEY_ID=<b2-key-id>`
- `S3_SECRET_ACCESS_KEY=<b2-app-key>`
- `S3_ADDRESSING_STYLE=path`
- `OFFICE_PREVIEW_MODE=direct`
- `GOTENBERG_URL=https://<your-gotenberg>.clawcloudrun.com`
- `GOTENBERG_USERNAME=<username>` (if basic auth enabled)
- `GOTENBERG_PASSWORD=<password>`
- `CODE_EXEC_BACKEND=e2b`
- `E2B_API_KEY=<e2b-api-key>`
- `E2B_TEMPLATE=code-interpreter`
- `GEMINI_API_KEY=<gemini-api-key>`
- `CLOUDFLARE_ACCOUNT_ID=<cf-account-id>`
- `CLOUDFLARE_API_TOKEN=<cf-api-token>`

### 3. Background Worker (Railway Free · `backend/Dockerfile.worker`)
Set Root Directory to `backend` and Dockerfile Path to `Dockerfile.worker`.
Share the same `DATABASE_URL`, `DB_POOL_SIZE=3`, `DB_MAX_OVERFLOW=5`, `REDIS_URL`, `STORAGE_DRIVER` / `S3_*`, `OFFICE_PREVIEW_MODE=direct`, `GEMINI_API_KEY`, `CLOUDFLARE_*`, `JWT_SECRET`, and `INTEGRATIONS_ENCRYPTION_KEY` as the API service, plus:
- `ENV=production`
- `SPACE_FILE_INDEX_CONCURRENCY=1`

### 4. Gotenberg / LibreOffice (ClawCloud Run)
Deploy image `gotenberg/gotenberg:8` (~0.5 vCPU, 1 GB RAM) on port `3000` with:
- `GOTENBERG_API_ENABLE_BASIC_AUTH=true`
- `GOTENBERG_API_BASIC_AUTH_USERNAME=<username>`
- `GOTENBERG_API_BASIC_AUTH_PASSWORD=<password>`
