# Aryama AI

Aryama AI is a full-stack autonomous AI assistant and cognitive agent workspace featuring multi-layer persistent memory, sandboxed tool execution, real-time Server-Sent Events (SSE) streaming, and an inspector panel.

---

## Architecture Overview

- **Backend (`backend/`)**:
  - **Framework**: Python 3.12 + FastAPI
  - **Databases**:
    - PostgreSQL 16 with `pgvector` (users, permanent chats, vector embeddings, audit log)
    - MongoDB 7 (guest sessions with 48h TTL)
    - Redis 7 (queue for asynchronous memory consolidation workers)
  - **Tool Suite**: Sandboxed Python runner, exact math calculator (SymPy/Pint), web search & article reader, page-level document RAG, and multimodal vision.
  - **Governance**: Execution budget loop limiter, AST parameter sanitizer, and SHA-256 cryptographic audit ledger.

- **Frontend (`frontend/`)**:
  - **Framework**: React 19 + Vite
  - **Styling**: Tailwind CSS v4
  - **State Management**: Zustand + TanStack Query
  - **Features**: Real-time SSE streaming, collapsible Inspector Drawer (Turn Timeline, Sources, Artifacts, Activity), Space Memory Manager, and Responsive UI.

---

## Quick Start

### 1. Prerequisites
- Node.js 20+
- Python 3.12+
- Docker & Docker Compose

### 2. Setup

```bash
# 1. Setup Backend
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env # Fill in your API keys

# 2. Setup Frontend
cd ../frontend
npm install
cp .env.example .env
```

### 3. Launch Development Stack

From the project root:
```bash
./dev.sh
```
Or:
```bash
npm run dev
```

- **Frontend**: http://localhost:5173
- **Backend API**: http://localhost:8000
- **API Docs**: http://localhost:8000/docs
