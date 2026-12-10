# Aryama AI — Backend

Production-grade Autonomous AI Agent backend built with **Python 3.12**, **FastAPI**, and **PostgreSQL (pgvector)**, featuring native multi-tool orchestration, multi-layer memory (like ChatGPT / Mem0), real-time Server-Sent Events (SSE) streaming, and strict security governance sentinels.

---

## Key Capabilities & Architecture

### 1. The 6-Tool Suite
1. **Exact Calculator & Unit Converter**: Powered by `sympy` (symbolic algebra) and `pint` (physical unit conversions e.g. `100 km/h to mph`, `72 F to C`) to prevent LLM hallucination on exact numbers.
2. **Sandboxed Python Code Runner**: Executes scripts in an isolated subprocess with 256MB RAM cap and 10s timeout. Automatically captures generated `matplotlib.pyplot` figures, saving them to disk and streaming them inline to chat.
3. **Page-Level File Search (RAG)**: Ingests PDFs, DOCX, and CSVs. Chunks retain exact page-number metadata for verifiable citations (`[Doc: annual_report.pdf, Page 14]`). Uses PostgreSQL `pgvector` for hybrid vector + keyword search.
4. **Multi-Layer Persistent Memory**: Dual-write memory (proactive `remember_fact` / `forget_fact` agent tools + async background contradiction resolution). Pre-injects top relevant facts into the prompt on each turn.
5. **Web Search & Article Reader**: Uses `duckduckgo_search` for search snippets and `trafilatura` for boilerplate removal, returning clean markdown and citations `[Source](url)`.
6. **Multimodal Vision & OCR**: Direct multimodal image ingestion with Gemini 2.5 Flash native vision, supporting screenshots, graphs, diagrams, and photos.

---

### 2. Active Security & Governance Guardrails
* **Loop Limiter**: Strict hard cap of **5 tool calls per turn** preventing recursive execution or token drain.
* **Parameter Sanitizer**: Inspects tool arguments with AST and regex; rejects dangerous imports (`os.system`, `subprocess`, `rm -rf`) and enforces read-only `SELECT` statements for SQL.
* **10-Second Timeout Sentinel**: Async supervisor (`asyncio.wait_for`) that cancels hanging scraping or script operations after 10 seconds.
* **Cryptographic Audit Ledger**: Every tool execution is recorded in PostgreSQL `tool_calls` with exact input parameters, output payload, latency, and a deterministic **SHA-256 integrity hash**.

---

## Getting Started

### Prerequisites
* Python 3.12+ (or `uv`)
* Docker & Docker Compose (or PostgreSQL 16 with `pgvector`)
* Google Gemini API Key

### Installation

1. **Clone and navigate to the backend:**
   ```bash
   cd Backend-Python
   ```

2. **Create virtual environment and install dependencies:**
   ```bash
   uv venv .venv
   source .venv/bin/activate
   uv pip install -r requirements.txt
   ```

3. **Configure Environment:**
   Create `.env` file (or copy from `.env.example`):
   ```env
   ENV=development
   PORT=8000
   DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/gemini_agent
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-2.5-flash
   JWT_SECRET=your_jwt_secret_here
   ```

4. **Start PostgreSQL with pgvector:**
   ```bash
   docker compose up -d
   ```

5. **Start the FastAPI Server:**
   ```bash
   .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
   ```

---

## Running Automated Evals & Tests

Run the complete test suite (unit tests, security sanitizer tests, math precision, and code execution sandboxing):

```bash
PYTHONPATH=. .venv/bin/pytest evals/test_suite.py -v
```

Output:
```
evals/test_suite.py::test_calculator_exact_math PASSED
evals/test_suite.py::test_calculator_unit_conversion PASSED
evals/test_suite.py::test_parameter_sanitizer_blocks_rce PASSED
evals/test_suite.py::test_parameter_sanitizer_blocks_destructive_sql PASSED
evals/test_suite.py::test_loop_limiter_caps_budget PASSED
evals/test_suite.py::test_cryptographic_audit_hash_deterministic PASSED
evals/test_suite.py::test_code_executor_sandbox_and_plot_export PASSED
```

### Personal provider connections

Set `INTEGRATIONS_ENCRYPTION_KEY` in the backend deployment's secret store to
a standard Base64-encoded 32-byte random key. For example, generate one with
`openssl rand -base64 32` and copy it directly into the secret store. Keep this
key stable across backend instances and restarts. Back it up separately from
Postgres. Replacing it without re-encrypting credentials requires users to
replace their provider keys. The backend creates the connection and preference
tables at startup.

Users can connect a provider under **Settings → Integrations**. The optional
`INTEGRATIONS_INCLUDED_MODELS` allowlist accepts comma-separated IDs of
server-configured models. Configure the deployed frontend origin in
`FRONTEND_URL`. For hosted installations, leave `INTEGRATIONS_ALLOW_LOCAL`
disabled so custom endpoints can only reach public HTTPS destinations.
