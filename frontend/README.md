# Aryama AI frontend

The frontend is the React 19 + TypeScript single-page application for Aryama. It uses Vite, React Router, Tailwind CSS, Zustand, and TanStack Query. The shared workspace shell hosts Spaces, chat history, quick chat, individual Space pages, authentication, and settings.

## Run locally

From the repository root, use `npm run dev` to start the complete development stack. To run just Vite while a backend is already available:

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Vite serves the app at `http://localhost:5173`. `VITE_API_BASE_URL` can be left empty to use the development proxy configured in `vite.config.js`; set it when the API is at a different address.

## Routes

- `/` — Spaces home
- `/quick-chat` — standalone quick chat
- `/quick-chat/history` — searchable history of saved Quick Chats
- `/s/:spaceId` — Space overview, chats, sources, progress, and settings
- `/s/:spaceId/chat` — chat within a Space
- `/c/:sessionId` — saved conversation
- `/uc/:sessionId` — guest conversation
- `/login` and `/register` — authentication

## Interactive assistant replies

Assistant Markdown can contain `openui` fences for quizzes, flashcards, checklists, steps, metrics, ECharts plots and diagrams. Use a standalone `mermaid` fence for a diagram on its own. Controls are local to the rendered message. Reloading restores the original reply, without retaining selections or writing learning memories.

After changing the component schemas in `src/components/genui/library.tsx`, keep `../backend/app/presentation/ui_specs.py` in sync and restart the backend so the model sees the same signatures as the renderer.

## Useful commands

```bash
npm run dev
npm run lint
npm test
npm run build
npm run check:contrast
```

Tests use Vitest, Testing Library, and jsdom. The contrast script checks the shared color tokens in both themes.
