# Aryama AI frontend

The frontend is the React single-page application for Aryama. It uses Vite, React Router, Tailwind CSS, Zustand, and TanStack Query. The shared workspace shell hosts Spaces, chat history, quick chat, individual Space pages, authentication, and settings.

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
- `/s/:spaceId` — Space overview, files, and instructions
- `/s/:spaceId/chat` — chat within a Space
- `/c/:sessionId` — saved conversation
- `/uc/:sessionId` — guest conversation
- `/login` and `/register` — authentication

## Useful commands

```bash
npm run dev
npm run lint
npm test
npm run build
npm run check:contrast
```

Tests use Vitest, Testing Library, and jsdom. The contrast script checks the shared color tokens in both themes.
