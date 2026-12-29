# Voxora Frontend

The client-side web application for **Voxora**, built with React, TypeScript (strict mode), Vite, Tailwind CSS, Radix UI, Redux Toolkit, RTK Query, React Router, React Hook Form, Zod, and Socket.IO Client.

For full engineering standards and architectural rules, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Render the responsive, accessible UI across desktop, tablet, and mobile viewports.
- Manage client routing (with route-level lazy loading), shared UI state (Redux Toolkit), server state (RTK Query), and real-time socket transport boundaries (Socket.IO Client).
- Provide reusable Atomic Design UI primitives styled with Tailwind CSS design tokens and Radix UI accessibility primitives.
- Keep all authorization and durable persistence responsibilities on the server.

## Technology Stack

- **Core:** React 19, TypeScript (strict mode), Vite 8, React Router
- **Styling & Accessible UI:** Tailwind CSS v4 (`@tailwindcss/vite`), CSS custom-property design tokens, Radix UI (`radix-ui`) — see [ADR 0004](../docs/ADR/0004-frontend-styling-tailwind-css.md) & [ADR 0005](../docs/ADR/0005-accessible-component-primitives-radix-ui.md)
- **State & Networking:** Redux Toolkit, RTK Query, React Hook Form, Zod, Socket.IO Client
- **Quality & Testing:** ESLint, Prettier, Vitest, React Testing Library, MSW (`msw/node` + `msw/http`), Playwright — see [ADR 0007](../docs/ADR/0007-frontend-testing-vitest-rtl-msw.md)

## Directory & Architecture Overview

```text
frontend/
├── public/                 # Static public assets (favicon.svg)
├── src/
│   ├── app/
│   │   ├── config/         # Zod-validated public VITE_* config (env.ts)
│   │   ├── providers/      # Redux Provider wrapper
│   │   ├── router/         # React Router configuration + lazy route wrappers
│   │   └── store/          # Redux Toolkit store, typed hooks, uiSlice
│   ├── components/
│   │   ├── atoms/          # Button, Badge, RouteFallback
│   │   ├── molecules/      # ArchitectureDialog (Radix Dialog wrapper)
│   │   ├── organisms/      # AppHeader
│   │   └── templates/      # PageContainer
│   ├── hooks/              # Custom hooks (useSocketStatus)
│   ├── layouts/            # AppLayout shell
│   ├── pages/              # LandingPage, StatusPage, NotFoundPage
│   ├── services/
│   │   ├── api/            # RTK Query baseApi (/health integration boundary)
│   │   └── socket/         # Lazy Socket.IO Client boundary (autoConnect: false)
│   ├── styles/             # Design tokens (tokens.css) + Tailwind entry (index.css)
│   ├── types/              # Shared API response and health types
│   ├── utils/              # Small helpers (cn)
│   ├── App.tsx
│   └── main.tsx
├── tests/
│   ├── e2e/                # Playwright smoke test
│   ├── mocks/              # MSW v3 HTTP handlers
│   ├── unit/               # Vitest + React Testing Library specs
│   └── setup.ts            # jest-dom + cleanup + MSW server lifecycle
├── .env.example
├── eslint.config.js
├── playwright.config.ts
├── tsconfig.json
└── vite.config.ts
```

## Environment Variables

Copy `.env.example` to `.env` if overriding defaults locally. Never put secrets in `VITE_*` variables—all `VITE_*` variables are exposed to the browser bundle.

| Variable            | Description                                  | Example / Default              |
| ------------------- | -------------------------------------------- | ------------------------------ |
| `VITE_APP_NAME`     | Application title shown in UI                | `Voxora`                       |
| `VITE_API_BASE_URL` | Base URL for backend `/api/v1` HTTP requests | `http://localhost:4000/api/v1` |
| `VITE_SOCKET_URL`   | Base URL for Socket.IO server connection     | `http://localhost:4000`        |

## Local Development Setup

Prerequisites: Node.js `>=22.12.0` and npm `>=10`.

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

## Available Scripts

- `npm run dev` — Start the Vite development server.
- `npm run build` — Run TypeScript type check and build production assets to `dist/`.
- `npm run preview` — Preview the production build locally.
- `npm run typecheck` — Run strict `tsc --noEmit`.
- `npm run lint` — Run ESLint across TypeScript/TSX files.
- `npm run format` / `npm run format:check` — Format or check formatting with Prettier.
- `npm run test` / `npm run test:watch` — Run Vitest + React Testing Library + MSW unit/integration tests.
- `npm run test:e2e` — Run Playwright browser smoke tests (requires Playwright Chromium browser installed via `npx playwright install chromium` in supported environments).

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [Architecture Overview](../docs/ARCHITECTURE.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
