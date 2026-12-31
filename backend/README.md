# Aryama AI backend

Aryama’s backend is a FastAPI application with asynchronous SQLAlchemy persistence, model-provider adapters, chat and Space APIs, and a separate Redis-backed worker for memory, source sync, file indexing and embedding recovery. PostgreSQL with pgvector stores signed-in data and searchable document and memory embeddings. Guest chats expire after 48 hours without a message update. PostgreSQL filters expired rows immediately and the existing maintenance loop removes them in batches of 100, queuing attachment cleanup. Redis queues background memory work. The same worker automatically [recovers missing embeddings](../ARCHITECTURE.md#6-recovering-missing-embeddings) from PostgreSQL on startup and periodically thereafter.

## Requirements

- Python 3.12+
- Docker Compose, or compatible PostgreSQL with pgvector and Redis services
- A Gemini API key for the required default provider configuration
- Linux with bubblewrap for the isolated Python execution tool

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
.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

In a second terminal:

```bash
cd backend
.venv/bin/python -m app.workers.memory_worker
```

The API health endpoint is `GET /health`; the generated OpenAPI documentation is available at `/docs` on the API host.

## Configuration

Settings are loaded from `backend/.env`; see `.env.example` for the supported environment variables. `GEMINI_API_KEY` is required by the current settings model. Other provider keys, search credentials, Cloudflare embeddings, and S3-compatible storage are optional. Personal provider connections require `INTEGRATIONS_ENCRYPTION_KEY`, a standard Base64-encoded 32-byte key. For a hosted installation, configure `FRONTEND_URL`, keep any storage bucket private, and leave `INTEGRATIONS_ALLOW_LOCAL=false` unless local custom endpoints are specifically needed.

### Private upload storage

Set `STORAGE_DRIVER=local` in `backend/.env` to store originals under `backend/private_uploads` (override with `PRIVATE_UPLOADS_DIR`). Use the same directory on the API and worker. File uploads and attachments require a signed-in account (guests cannot upload or attach files).

For signed-in chat attachments, Space files, and generated outputs, create a private bucket and grant the application object read, write and delete access. The provider must support S3 Signature V4, GET, HEAD, DELETE, COPY, and presigned PUT with conditional creation (`If-None-Match: *`). Configure a bucket lifecycle rule to abort incomplete multipart uploads after 1 day. Objects are stored under user-wise prefixes (`users/<user_id_hex>/chat/` and `users/<user_id_hex>/documents/`). Edit the existing lines in `backend/.env`. This example uses Cloudflare R2.

```dotenv
STORAGE_DRIVER=s3
S3_ENDPOINT_URL=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=aryama-attachments
S3_ACCESS_KEY_ID=<access-key-id>
S3_SECRET_ACCESS_KEY=<secret-access-key>
S3_ADDRESSING_STYLE=path
```

| Provider | S3_ENDPOINT_URL | S3_REGION | S3_ADDRESSING_STYLE |
| --- | --- | --- | --- |
| AWS S3 | Leave empty for SDK discovery or use the regional endpoint | Bucket region, e.g. `us-west-2` | `auto` |
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` | `auto` | `path` |
| Local MinIO example | `http://localhost:9000` | Server region, e.g. `us-east-1` | `path` |
| Other compatible services | Provider's S3 API endpoint | Provider's signing region | `path`, `virtual` or `auto` |

Use HTTPS outside local development. The API, worker and users' browsers must all reach the configured endpoint. In path style the bucket is in the URL path. In virtual style it is a hostname prefix. After checking access, Aryama issues a five-minute signed URL for a remote chat download. Treat that URL as private.

For direct Space uploads, configure bucket CORS to allow `PUT` from the frontend origins. Allow request headers `Content-Type`, `Content-Disposition`, `Cache-Control`, and `If-None-Match`. The browser supplies the signed content length when sending the file. Space upload URLs are valid for 15 minutes, with an hour to confirm the upload. The maintenance worker cleans up expired, unconfirmed uploads.

If storage is unavailable during transfer or verification, the UI reports the upload failure and the file is not indexed. The browser retries transient confirmation errors once without sending the file again. Already confirmed files stay queued if the job queue is unavailable. The worker dispatches those records when the queue recovers. Storage failures while reading a confirmed file use the indexing retry policy.

Restart the API and worker with matching settings. Test a signed-in chat upload and download, then upload a Space file and verify indexing and deletion. Missing required S3 settings fail startup. Remote errors do not redirect new uploads to disk.

**Existing deployments and migration**

- Configure `STORAGE_DRIVER=s3` with `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` (plus `S3_ENDPOINT_URL` / `S3_ADDRESSING_STYLE` for S3-compatible providers). With no `STORAGE_DRIVER` set, the default is `local`.
- Per-user storage quotas default to `DEFAULT_USER_STORAGE_QUOTA_MB=500` and `DEFAULT_USER_MAX_FILES=500` (overridable per user via `users.storage_quota_bytes`).
- Use `backend/scripts/migrate_uploads_to_s3.py --dry-run` (then `--apply`) to migrate local or legacy flat-key objects into `users/<user_id_hex>/...` and backfill `stored_files`, and `backend/scripts/reconcile_storage.py --dry-run` to audit orphaned objects.

### Upload limits

- **Chat attachments:** up to 10 files per message; 20 MB per image, 50 MB per document.
- **Space uploads:** up to 100 MiB per file and per request. Use disk-backed temporary storage (set `TMPDIR` before startup) for both API and worker. Multipart uploads spool before storage, and remote PDFs download to a temporary file for indexing. RAM-backed temporary directories count against the memory budget. For local storage, both processes need the same private upload directory. File size alone does not bound PDF decompression or OCR memory.

## Main API areas

All application API routes use the `/api` prefix:

- `/api/auth` — registration, login, refresh, logout, and current-user lookup
- `/api/chat` — model list, streamed chat, sessions, search, usage, and attachments
- `/api/spaces` — Space CRUD, file uploads and indexing progress, source management, and Space progress tracking (`/api/spaces/{space_id}/progress`)
- `/api/memory` — memory facts, settings, and conflict resolution
- `/api/integrations` — signed-in users’ provider connections
- `/api/connections` and `/api/webhooks/github` — GitHub App connections and webhook delivery
- `/api/preferences` — account settings and favorites

Chat streaming uses `POST /api/chat/stream` with multipart form data and Server-Sent Events. See the route definitions in `app/api/` and the OpenAPI UI for request and response schemas.

## Tests

Run the backend's compact suite from `backend/` with:

```bash
.venv/bin/python -m pytest evals/test_suite.py
```

Run all backend eval tests with:

```bash
.venv/bin/python -m pytest evals/
```

Use dedicated test PostgreSQL and Redis resources. Run `npm run db:migrate` from the repository root with the test database configuration before running the database-backed evals. Frontend lint, build, tests, and contrast checks are documented in [`../frontend/README.md`](../frontend/README.md).

## Memory behavior and rollout

Start the updated API before the worker. The API startup migration adds the memory controls, evidence and temporary-chat fields. Stop older worker versions before enabling the new write path. No new services are required.

- **Account controls** separate the master switch, automatic learning, reference to prior chats and global learning from Spaces. Cross-Space learning defaults to off. Local-only and disabled turns cannot later be promoted by the summarizer. A Space can use the account defaults, restrict recall to itself, or disable memory. Editing saved facts in Settings remains available.
- **Temporary chat** is hidden from lists and search. Its authenticated link works for 24 hours. The worker removes expired chats and schedules attachment cleanup during maintenance. This is server-side storage with a time limit. An offline worker delays physical removal.
- **Saving** writes an inactive pending row. Redis notification follows commit. The worker also scans pending rows, so recovery does not depend on successful notification. The same job can be delivered more than once. When a relevant deletion marker requires semantic comparison and embeddings are unavailable, inferred facts may remain pending.
- **Recall** uses eligible live facts, lexical matches and available embeddings. Confidence labels come from explicit confirmation, pins and the number of supporting chats. They are heuristics. New evidence records include prompt IDs. Old session-only evidence cannot be attributed to a particular branch retroactively.
- **Delete fact** removes one fact and suppresses automatic relearning in its scope for a year. **Forget across chats** removes normalized text copies, permanently suppresses re-extraction across scopes, and excludes linked or text-matching chats from personalization. Explicit saves can override suppression. Original transcripts remain searchable by their owner. Unlinked paraphrases can still exist, especially without embeddings. Current conversation text remains visible to the model in that conversation.
- **Clear all memory** deletes facts, pending saves, conflicts and progress, and excludes existing chats from personalization. It retains transcripts and suppression markers. **Export** downloads active facts across scopes as JSON.
- **Learning progress** tracks Space-scoped topics, statuses (`planned`, `introduced`, `practicing`, `covered`, `independent`), notes, and next steps in `space_progress` with revision history in `space_progress_revisions`. In-chat `update_space_progress` / `get_space_progress` tools and always-on `<SpaceProgress>` context injection work independently of global automatic fact learning; deleting a chat rolls back only that chat's revisions and reverts shared topics to their prior state. Summaries use bounded windows with overlap and update the prior digest incrementally.

Run the memory acceptance suite against a dedicated test database with the schema initialized. The tests create synthetic users and commit transactions. Use a separate Redis database for queue tests.

```bash
.venv/bin/python -m pytest -q evals/test_memory_controls.py evals/test_space_continuity.py evals/test_space_progress.py evals/test_memory.py evals/test_memory_v2.py
```

These tests exercise deterministic retrieval, isolation, expiry, corrections, suppression, concurrent delivery and continuity. They do not estimate the accuracy of a live model or measure production request latency.

## GitHub repository search

Sync verifies the branch and tree and records a count of eligible paths. It removes that source's old code documents on the next successful sync. Optional issue and pull request text remains searchable. Repository files do not go through the embedding pipeline.

For connected repositories on the default branch, `github_search_code` uses [GitHub Code Search](https://docs.github.com/en/rest/search/search#search-code). The API requires authentication, limits searches to 10 per minute and indexes files smaller than 384 KB. The backend verifies up to five candidate files against the selected branch head. It returns case-insensitive literal matches with commit links and line numbers. Indexing delays can hide recent changes.

For public URLs without a connection, other branches, search failures or no verified hits, the backend lists the live tree and checks up to three additional files chosen by path relevance. These results are explicitly partial. The agent can continue with `github_list_tree` and `github_read_file`. Search reads at most 1 MiB per candidate and stays within the attached path. No repository archive or snapshot cache is used.

## Code workspace

See the [architecture guide](../ARCHITECTURE.md#7-hybrid-code-execution-and-file-inspection). Install the updated requirements in the interpreter used by Bubblewrap, including a custom PYTHON_SANDBOX_BIN if configured. PDF inspection uses Poppler. Office page rendering requires /usr/bin/libreoffice. SANDBOX_DATASETS defaults to an empty mapping. Configure only operator-approved public endpoints. No database migration is required.
