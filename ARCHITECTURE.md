# Aryama AI architecture

The [root scripts](package.json) start three processes. React 19 and TypeScript run in the browser via Vite. FastAPI handles HTTP and streams chat events over SSE. A separate Python worker handles background jobs through Redis and BullMQ.

```text
Browser ── HTTP / SSE ── FastAPI ── PostgreSQL + pgvector (accounts, branches, Spaces, memory)
                           │    ├── MongoDB (guest sessions)
                           │    └── local storage or R2 (attachments)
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

Reply writes recheck the target. In-place regeneration locks the latest active message, checks its ID, role and parent, and preserves previous attempt metadata. The caller retains transaction and turn lease ownership. Guest histories use a separate persistence path.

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

Run `npm run dev:worker` with PostgreSQL, Redis and the configured Cloudflare account available. No separate queue service or schema migration is required. Inspect prioritized, active, delayed and failed counts together. A zero waiting count alone does not establish that recovery is complete.

## Verification

Run `npm run test:backend` and `npm run test:frontend` independently so a provider failure cannot skip the browser-side suite. Run `npm run build`, `npm run typecheck`, `npm run lint`, `npm run check:sizes` and `npm --prefix frontend run check:contrast` for static and build checks. Backend typecheck compiles Python bytecode. The backend suite includes database integration tests and live provider calls.
