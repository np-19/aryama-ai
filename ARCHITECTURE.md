# Aryama AI architecture

Root [docker-compose.yml](docker-compose.yml) starts three containers (`frontend`, `api`, `worker`). React 19 and TypeScript are served via Nginx (`frontend/Dockerfile`). FastAPI handles HTTP and streams chat events over SSE (`backend/Dockerfile.local` locally, `backend/Dockerfile.api` in cloud). A separate Python worker handles background jobs through Redis and BullMQ (`backend/Dockerfile.worker`).

```text
Browser ── HTTP / SSE ── FastAPI ── PostgreSQL + pgvector (accounts, guests, branches, Spaces, memory)
                           │    └── local disk or S3-compatible storage (attachments and Space files)
                           ↓
                      Redis / BullMQ ── Python workers ── storage and provider APIs
```

The API and worker need access to the same uploaded bytes. TanStack Query caches server data in the browser. Local React and Zustand state cover interactions such as streaming and pending uploads. Use [setup instructions](README.md) for startup and the running API's `/docs` for request schemas.

## 1. Scheduling source sync

[Source routes](backend/app/api/space_sources.py) validate configuration and lock existing rows before edits or manual sync. [source_queue.py](backend/app/services/source_queue.py) owns the transition for notes, URLs and GitHub repositories. It clears previous errors, sets a new revision timestamp, commits the queued state and then schedules the job.

GitHub pushes update matching connected repositories and return the affected IDs in one SQL statement. A disconnect that commits while the update waits removes the row from consideration. [Sync processing](backend/app/services/source_sync.py) checks the revision before applying results, including retry state. A retryable failure returns to queued in that guarded write.

Database commit and Redis publication are separate operations. A publication failure can leave a queued row. Check worker and queue state before requesting a manual sync. File indexing has a separate worker path.

## 2. Stopping a streamed turn

The browser may stop reading before the server saves the partial reply. [useStoppedReply](frontend/src/hooks/useStoppedReply.ts) keeps the local reply visible while history catches up. It invalidates only the affected session after successive waits of 0.5, 1, 2 and 4 seconds. A stopped reply immediately following the matching prompt ends the wait early. The last attempt releases the guard so history can recover even if persistence failed. These are retry delays, not a deadline for a network response.

[useChatTurn](frontend/src/hooks/useChatTurn.ts) coordinates history, navigation and version changes with [useStreamTurn](frontend/src/hooks/useStreamTurn.ts). Starting another turn, leaving the conversation or unmounting cancels pending reconciliation.

## 3. Upload and indexing progress

[useSpaceUploads](frontend/src/hooks/useSpaceUploads.ts) uses two transfer workers per batch. Each file gets its own upload ID, even if filenames match. [The upload adapter](frontend/src/lib/spaceUpload.ts) returns the server's `source_id`. Acceptance means the file is queued for indexing. The hook refreshes the Space while waiting for that ID, retiring the temporary row on a match or after a ten-second grace period. Responses without an ID use a short completion notice.

[SpaceSources](frontend/src/components/spaces/SpaceSources.tsx) renders the persisted source's status, errors and `config.index_progress` after handoff. A reload can recover this progress from the Space. Transfer concurrency and worker concurrency are independent.

## 4. Account conversation branches

[branches.py](backend/app/db/branches.py) owns the message tree. Ordinary prompts extend the active chain. Edits share the original parent and turn sequence. Selection identifies a preferred sibling while active flags identify the visible path. Switching versions preserves nested choices, invalidates affected summaries and refreshes branch evidence.

Reply writes recheck the target. In-place regeneration locks the latest active message, checks its ID, role and parent, and preserves previous attempt metadata. The caller retains transaction and turn lease ownership. Guest messages live in PostgreSQL guest_sessions as JSONB. After 48 hours of inactivity they are hidden from reads and claims. The existing worker purges expired rows and queues attachment cleanup. Sign-in moves the messages and removes the guest row in one transaction.

## 5. Space retrieval

[RetrievalPolicy](backend/app/orchestrator/retrieval_policy.py) derives one immutable decision from the turn scope. The agent, prompt builder and tool executor use it for automatic retrieval, instructions and tool availability.

| Scope or setting | Behavior |
| --- | --- |
| Space or session documents | Eligible for automatic prefetch when enabled, subject to the agent's user and small-talk checks |
| GitHub repository without Space documents | Prefer GitHub tools. Synced discussions remain searchable on demand and alone do not trigger prefetch |
| Automatic search disabled | Skip prefetch while retaining applicable tools |
| Strict knowledge mode | Suppress web search independently of the prefetch setting |

## 6. Recovering missing embeddings

Document ingestion, memory reconciliation and summarization still attempt embeddings during their normal processing. When a vector is unavailable the application can commit text and continue keyword search. A ready file means the text is searchable. Semantic coverage can lag behind it. A provider outage no longer forces the file worker to repeat parsing just to retry embeddings.

```text
PostgreSQL rows with NULL embedding
    ↓ scan at worker startup and 60 seconds after each scan
Redis / BullMQ · aryama-embeddings · one job per record kind and ID
    ↓ fetch current text and verify eligibility
Cloudflare BGE-M3
    ├─ unavailable → keep job delayed for retry
    └─ valid vector → recheck locked row → commit → acknowledge
```

The [embedding worker](backend/app/workers/embedding_worker.py) runs alongside the existing workers. PostgreSQL supplies the backlog after a crash or Redis loss. The scanner reads IDs in pages of 200. Stable job IDs suppress duplicate queue entries. Memory facts and episode and session summaries have higher priority than document chunks. Jobs carry IDs only. Interactive search queries remain synchronous.

The worker skips existing vectors, expired or superseded facts, disabled memory scopes and excluded or temporary conversation summaries. It does not reconstruct forgotten facts from deletion markers. It reads chunk text using the same 2,400-character limit as ingestion. Session summaries include the session title. The provider call runs outside the database transaction. A changed input causes a retry. A deleted or ineligible record ends the job without a write. A crash after commit is safe because redelivery sees the saved vector.

[Quota handling](backend/app/core/embedding_quota.py) shares a confirmed daily allowance error across processes using an account-specific Redis key expiring at midnight UTC. Other failures use exponential backoff with jitter capped at 30 minutes for queued retries. Empty input stays in the failed set for inspection. A cold start with a large backlog can require many provider requests because recovery processes one row per job.

Run `docker compose up` with PostgreSQL, Redis and the configured Cloudflare account available. No separate queue service or schema migration is required. Inspect prioritized, active, delayed and failed counts together. A zero waiting count alone does not establish that recovery is complete.

## 7. Hybrid code execution and file inspection

The model uses the existing `execute_python_code` and `read_space_source` declarations. [ToolExecutor](backend/app/orchestrator/tool_executor.py) applies the turn policy and dispatches both. No second tool registry or file-listing tool is needed.

```text
model → native tool dispatcher → validated read plan → existing services
                                      ↓ selected files and results
                                   Bubblewrap
                                      ↓ output files or a visual
                         private attachments or model input
```

### 1. Sandbox filesystem

[Workspace resolution](backend/app/services/file_workspace.py) checks the account, chat, expiration, active user messages and current Space. Staging accepts up to eight file IDs with a combined 160 MiB local input budget. IDs distinguish duplicate names. The [executor](backend/app/tools/code_executor.py) mounts inputs read-only under /input for Bubblewrap. Vercel Sandbox receives temporary copies inside the remote microVM. Both run each script in a new workspace. The process has no application credentials or direct network connection.

The persistent unit is a file. Save it under /output or its /workspace alias. Successful runs publish up to eight flat files totaling 25 MiB as private attachments on the initiating prompt. Reopen them by staging their IDs on another run. Directory trees, Python variables and scratch files do not persist. Output names are versioned by attachment ID. Chat deletion uses the existing attachment cleanup path. Files published before a cancelled or regenerated response may remain available via the file list.

The [output collector](backend/app/tools/sandbox_outputs.py) validates counts, sizes and names before reading each batch, then checks the transfer size. Rejected batches and failed scripts publish nothing. Workspaces keep plots private. Two execution slots are available per backend process, including Office jobs. The script deadline is 14 seconds and the complete workspace deadline is 60 seconds. Cancellation signals the child or remote VM. VM startup and shutdown can still take time.

Local Compose shares the Bubblewrap-capable image and [syscall profile](backend/seccomp.local.json) between API and worker. Each container has a 4 GiB memory ceiling, two CPUs, 192 tasks and 768 MiB of temporary space. The Python runner limits CPU, address space, open descriptors and process creation. Only the fixed Office renderer is allowed to spawn its converter. The local driver scans scratch files every 200 ms for 128 MiB, 2,048 entries and 32 levels. Outside Compose use a quota-backed temp directory and service limits as well. Sampling cannot prevent transient spikes. The existing SELinux label exception remains for the read-only host key mount. Local ports bind to loopback.

### 2. SDK discovery and execution

Calling `execute_python_code` with empty code lists authorized operations, configured datasets and available attachments. Use `discover` with a name or scope such as `documents` or `github` to load only permitted schemas. The [workspace broker](backend/app/orchestrator/code_workspace.py) validates the optional `requests_json` array before execution. Each entry contains a tool name and arguments. The backend stages the results in order. Python reads them with `aryama.result(index)`. A dependent network request needs another execution. The limit is four staged requests per execution and eight brokered reads per turn including datasets and runtime attempts.

Bubblewrap and Vercel Sandbox scripts can use synchronous `aryama.call` for operations listed under `runtime`. For example, when both document tools are available, one script can choose the next read from a search hit.

```python
import aryama

hits = aryama.knowledge.search("retry policy")
for hit in hits:
    if hit.get("document"):
        source = aryama.knowledge.read(hit["document"], max_chunks=2)
        print(source)
        break
```

The [runtime broker](backend/app/orchestrator/workspace_reads.py) checks the registry, scope, schema and budget for every call over a private socket pair. Only indexed text, local lexical search, Space progress and previous chat tool results can be enabled. Use `aryama.knowledge.pages(name)` for indexed text pagination. For independent reads, `aryama.call_many([{"tool": name, "args": params}, ...])` runs up to three in parallel, returning results in input order. The entire batch is authorized and budgeted before dispatch. The broker validates protocol version and sequence on both transports. Catch `aryama.ReadError` and inspect `.code` for failures. The broker records status and timing without copying private arguments or results into nested audit records. Script output remains visible to the current model and activity stream. New saved Python tool records keep status, activity and attachment references, omitting raw code, stdout and stderr. This does not remove older records or redact final chat replies. For Vercel Sandbox the host relays framed command stderr to the broker and sends replies over command stdin. Vercel Sandbox receives the requested data inside the remote microVM. Internet access and public ingress are disabled. No callback server or host credentials are exposed to sandbox code. Network operations including embedding requests cannot be initiated through the runtime channel.

The [sandbox helpers](backend/sandbox/python/aryama.py) expose file metadata, paths, bounded text reads, generated files and images. For example, after staging a spreadsheet ID in the files argument, the model can run

```python
import aryama
import pandas as pd

sales = pd.read_excel(aryama.path("sales.xlsx"))
monthly = sales.groupby("month")["revenue"].sum()
monthly.to_excel(aryama.output("monthly.xlsx"))
print(monthly.describe())
```

### 3. Visual retrieval

New images still accompany the initial request. Signed-in models with tools receive a bounded recent manifest on later turns. Guest and tool-less vision sessions retain the earlier image replay behavior. Use `read_space_source` with mode `list` to page through available files in batches of 40 using chunk_offset. Mode `visual` takes file_id and optional one-based page_start. Text mode preserves existing reading and pagination.

The backend supplies image bytes to the provider after the tool batch, keeping raw bytes out of audit JSON and SSE. There is a four-image turn limit and a 10 MiB per-image limit. SDK scripts can request model inspection with `aryama.display_image(image)`. PDF rendering needs Poppler. Office rendering uses a separate headless LibreOffice conversion inside Bubblewrap. A text-only model can still work with extracted text.

### 4. Controlled networking

Use the existing search and webpage readers through the read plan. For fixed public JSON, CSV or other public data URLs, operators can set SANDBOX_DATASETS to a JSON object mapping aliases to trusted HTTPS URLs. No aliases are configured by default. Pass `dataset:sales.csv` in files to stage a configured alias. The [dataset loader](backend/app/services/workspace_network.py) rejects redirects, unapproved addresses, compressed responses and responses above 10 MiB. Up to two datasets can be staged per run. Strict knowledge mode excludes web reads and datasets. Keep credentials out of URLs. Operators should also enforce network egress restrictions at deployment.

### 5. GitHub

All five repository read tools (`repo_list_files`, `repo_grep`, `repo_read_file`, `repo_list_commits`, and `repo_get_pr_or_issue`) are available directly in GitHub Spaces and ad-hoc public GitHub URL chats, and can also be staged via `requests_json` inside `execute_python_code` for Python batch analysis. Code search uses an ephemeral `/tmp` LRU commit tarball snapshot + `ripgrep` (`rg`), with automatic GitHub REST API fallback for oversized monorepos. For example, stage `[{"tool":"repo_list_files","args":{}}]` as `requests_json` and inspect the first result with `aryama.result(0)`. Only explicitly printed results enter the Python observation. Nested operations have their own audit records.

### 6. Productivity and UI

The file picker accepts XLSX and PPTX. [Office previews](backend/app/services/office_preview.py) index bounded worksheet samples or slide text. Spreadsheet previews scan up to 100 sheets, 500 rows and 50 columns per sheet. Slide previews cover up to 200 slides. The preview targets 500,000 characters overall. Use staged originals for full analysis. The chat displays generated file downloads and the Activity inspector lists staged operations and durations. The browser uses the same authenticated downloads as other attachments.

### 7. Measuring overhead

From backend, run `PYTHONPATH=. .venv/bin/python scripts/benchmark_workspace.py`. For a fully enabled signed-in Space the harness compared 21 registered schemas with 18 native declarations. The approximate cost fell from 3,207 to 2,770 tokens using serialized characters divided by four. This comparison excludes prompt guidance, discovery calls, generated code, provider caching and execution time. It does not predict end-to-end savings. Smaller scopes can see less benefit. Add `--exercise` to run synthetic dependent and parallel history reads through the configured sandbox. This uses no LLM or database. Vercel Sandbox runs count toward monthly quota.

## Verification

Run `npm run test:backend` and `npm run test:frontend` independently so a provider failure cannot skip the browser-side suite. Run `npm run build`, `npm run typecheck`, `npm run lint`, `npm run check:sizes` and `npm --prefix frontend run check:contrast` for static and build checks. Backend typecheck compiles Python bytecode. The backend suite includes database integration tests and live provider calls.
