# Voxora

> **Every Voice Matters.**

Voxora is a real-time interactive polling and chat application designed around a shared room experience where hosts and authorized participants can create polls, cast votes, observe live results, and collaborate through real-time discussion.

For the complete engineering baseline, standards, and architectural constraints, see [docs/PROJECT_SPECIFICATION.md](docs/PROJECT_SPECIFICATION.md).

## Overview

Voxora combines live audience-polling workflows with room-based group chat in a responsive, full-stack TypeScript application. The repository is structured with separate frontend and backend applications backed by MongoDB Atlas and a managed Redis-compatible service.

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
- **Frontend:** React, Vite, React Router, Redux Toolkit, RTK Query, Socket.IO Client, React Hook Form, Zod
- **Backend:** Node.js LTS, Express, Socket.IO, MongoDB Atlas (Mongoose or native MongoDB driver — pending decision), managed Redis (`ioredis` or `node-redis`, with queue/stream coordination — pending decision), Zod, Pino, Helmet
- **Testing & Quality:** Vitest (or Jest for backend — pending decision), React Testing Library, MSW, Supertest, Playwright, k6, ESLint, Prettier
- **Infrastructure & Deployment:** Vercel (frontend), Render (backend), MongoDB Atlas, managed Redis, GitHub Actions, OpenAPI

## Repository Structure

```text
voxora/
├── frontend/               # React + TypeScript client application (planned)
│   └── README.md
├── backend/                # Node.js + Express + Socket.IO server (planned)
│   └── README.md
├── docs/                   # Engineering specification and foundational docs
│   ├── PROJECT_SPECIFICATION.md
│   ├── ARCHITECTURE.md
│   ├── DATABASE_DESIGN.md
│   ├── API_DOCUMENTATION.md
│   ├── SOCKET_EVENTS.md
│   └── ADR/
│       └── README.md
├── .github/
│   └── workflows/          # CI/CD workflows (pending)
├── .gitignore
└── README.md
```

## Local Development Setup

**Status: Pending.**

Frontend and backend applications have not been scaffolded yet. Local setup instructions, package scripts, and tooling prerequisites will be documented here once project initialization for each application begins.

## Testing

**Status: Pending.**

Testing commands and execution instructions will be documented here once the frontend, backend, E2E, and load-testing harnesses are initialized. Planned test coverage spans unit, repository, HTTP/Socket.IO integration, MSW component, Playwright E2E, and k6 load tests.

## Environment Configuration

**Status: Pending.**

Environment variable templates (`.env.example`) for local development, test, and production environments will be documented here during application setup. Secret values must never be committed to version control.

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
