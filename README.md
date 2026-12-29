# Voxora

> **Every Voice Matters.**

Voxora is a real-time interactive polling and chat application designed around a shared room experience where hosts and authorized participants can create polls, cast votes, observe live results, and collaborate through real-time discussion.

For the complete engineering baseline, standards, and architectural constraints, see [docs/PROJECT_SPECIFICATION.md](docs/PROJECT_SPECIFICATION.md).

## Overview

Voxora combines live audience-polling workflows with room-based group chat in a responsive, full-stack TypeScript application. The repository contains separate `frontend/` and `backend/` applications backed by MongoDB Atlas and a managed Redis-compatible service.

## Core Planned Features

- User registration, login, logout, refresh-token rotation, and authenticated user profiles
- Room creation, invitation/joining, and role-based membership and access control
- Poll creation, lifecycle management, and single-choice voting (designed to accommodate additional poll types later)
- Redis-backed atomic vote aggregation with durable, idempotent background persistence to MongoDB
- Room-scoped real-time vote result broadcasting
- Real-time room chat with cursor-paginated history, message editing, and deletion rules
- Ephemeral typing indicators and room presence
- User notification mute preferences and reconnection state recovery

## Technology Stack

- **Language:** TypeScript (strict mode across frontend and backend)
- **Frontend:** React, Vite, React Router, Tailwind CSS, Radix UI, Redux Toolkit, RTK Query, Socket.IO Client, React Hook Form, Zod
- **Backend:** Node.js LTS, Express, Socket.IO, MongoDB Atlas (Mongoose), managed Redis (`node-redis`), BullMQ, Zod, Pino, Helmet, CORS
- **Testing & Quality:** Vitest, React Testing Library, MSW, Supertest, Playwright, k6 (planned for load testing), ESLint, Prettier
- **Infrastructure & Deployment (Planned):** Vercel (frontend), Render (backend), MongoDB Atlas, managed Redis, GitHub Actions, OpenAPI

## Repository Structure

```text
voxora/
├── frontend/               # React + TypeScript + Vite SPA scaffold
│   ├── src/                # Atomic Design components, store, router, API & socket boundaries
│   ├── tests/              # Vitest + RTL + MSW tests and Playwright smoke test
│   ├── .env.example
│   ├── package.json
│   └── README.md
├── backend/                # Node.js + Express + Socket.IO modular monolith scaffold
│   ├── src/                # Config, database/Redis, queue, socket, middleware, health module
│   ├── tests/              # Vitest unit tests and Supertest integration tests
│   ├── .env.example
│   ├── package.json
│   └── README.md
├── docs/                   # Engineering specification, docs, and ADRs
│   ├── PROJECT_SPECIFICATION.md
│   ├── ARCHITECTURE.md
│   ├── DATABASE_DESIGN.md
│   ├── API_DOCUMENTATION.md
│   ├── SOCKET_EVENTS.md
│   └── ADR/                # Architecture Decision Records (0001–0009)
├── .github/
│   └── workflows/          # CI/CD workflows (pending)
├── .gitignore
└── README.md
```

## Local Development Setup

Prerequisites: Node.js `>=22.12.0` and npm `>=10`.

1. **Backend:**
   ```bash
   cd backend
   npm install
   cp .env.example .env
   npm run dev
   ```
2. **Frontend:**
   ```bash
   cd frontend
   npm install
   cp .env.example .env
   npm run dev
   ```

See [backend/README.md](backend/README.md) and [frontend/README.md](frontend/README.md) for full script and variable details.

## Testing

Unit, integration, type-check, lint, and build verification can be run independently in each application:

- **Backend (`backend/`):** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test`, `npm run build`
- **Frontend (`frontend/`):** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test`, `npm run build`, `npm run test:e2e` (Playwright smoke tests require browser binaries where supported)

## Environment Configuration

Template files are provided at [frontend/.env.example](frontend/.env.example) and [backend/.env.example](backend/.env.example) with safe placeholders only. Never commit `.env` files, credentials, or secrets, and never expose backend secrets via `VITE_*` variables.

## Documentation

- [Project & Engineering Specification](docs/PROJECT_SPECIFICATION.md) — Authoritative engineering baseline
- [Architecture Overview](docs/ARCHITECTURE.md)
- [Database Design](docs/DATABASE_DESIGN.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
- [Socket.IO Events](docs/SOCKET_EVENTS.md)
- [Architecture Decision Records (ADRs)](docs/ADR/README.md)
- [Frontend Overview](frontend/README.md)
- [Backend Overview](backend/README.md)

## Contribution & Git Workflow

Voxora follows a strictly Pull Request–based Git workflow:

1. **Long-lived branches:**
   - `main` — Production-ready branch.
   - `dev` — Integration branch.
2. **Task branches:** Create a short-lived branch from the latest `dev` using the established prefixes:
   - `feat/`, `fix/`, `chore/`, `docs/`, `test/`, `refactor/`, `perf/`, `ci/`
3. **Pull Requests:**
   - Never commit directly to `main` or `dev`.
   - Open a PR from your task branch into `dev` for review and merge.
   - Periodically open a release PR from `dev` into `main`.
4. **Commit convention:** Follow [Conventional Commits](https://www.conventionalcommits.org/).
5. **Security & quality:** Never commit `.env` files, credentials, or secrets, and follow all engineering and testing standards defined in [docs/PROJECT_SPECIFICATION.md](docs/PROJECT_SPECIFICATION.md).
