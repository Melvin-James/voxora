# Voxora Architecture Overview

This document summarizes the scaffolded architecture and settled baseline decisions for **Voxora**.

For the authoritative engineering baseline, non-functional requirements, and remaining open decisions, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## Architecture Overview

Voxora is structured as a TypeScript full-stack web application with explicit client/server boundaries:

- **Frontend (`frontend/`):** React + TypeScript SPA built with Vite, styled with **Tailwind CSS** ([ADR 0004](./ADR/0004-frontend-styling-tailwind-css.md)) and **Radix UI** primitives ([ADR 0005](./ADR/0005-accessible-component-primitives-radix-ui.md)), managed via Redux Toolkit and RTK Query, and planned for deployment on **Vercel**.
- **Backend (`backend/`):** Node.js + Express + Socket.IO modular monolith server, planned for deployment on **Render**.
- **Primary Durable Database:** **MongoDB Atlas** accessed through **Mongoose** ([ADR 0001](./ADR/0001-mongodb-access-layer-mongoose.md)).
- **Redis & Background Jobs:** Managed Redis accessed via **`node-redis`** ([ADR 0002](./ADR/0002-redis-client-node-redis.md)) and **BullMQ** using BullMQ's `node-redis` adapter ([ADR 0003](./ADR/0003-background-job-processing-bullmq.md)).

## Modular Monolith Approach

The backend uses a **modular monolith** architecture:

- Keeps transport, business rules, and persistence separated cleanly while matching the initial single-service Render deployment model.
- Current scaffold layout under `backend/src/`:
  - `config/env.ts` — Zod-validated startup configuration.
  - `common/` — HTTP status codes, centralized API routes & error codes, typed `AppError` hierarchy, standardized `sendSuccess`/`sendError` response helpers, shared DTO types, and reusable Zod `validateRequest` middleware.
  - `database/mongodb/` & `database/redis/` — Mongoose and `node-redis` connection lifecycle and readiness probe modules.
  - `infrastructure/` — Pino structured logger, BullMQ `node-redis` queue integration, and Socket.IO server boundary.
  - `middleware/` — Request ID correlation logging (`pino-http`), 404 handler, and centralized Express error handler.
  - `modules/health/` — Liveness (`GET /api/v1/health`, `GET /api/v1/health/live`) and dependency readiness (`GET /api/v1/health/ready`) endpoints with explicit DTOs and injected probes.
  - `app.ts` & `server.ts` — Separates Express app creation (testable directly via Supertest) from HTTP/Socket.IO server startup and graceful shutdown.

Domain feature modules (`auth`, `users`, `rooms`, `polls`, `votes`, `chat`, `notifications`) have not been implemented yet and will be added on dedicated feature branches.

## Frontend / Backend Separation

- **Frontend (`frontend/src/`):** Organized with Atomic Design UI layers (`components/atoms`, `molecules`, `organisms`, `templates`), `layouts/`, lazy-loaded `pages/`, `app/` (`config`, `providers`, `router`, `store`), `services/api/` (RTK Query `baseApi`), and `services/socket/` (Socket.IO Client boundary with `autoConnect: false`).
- **Backend (`backend/src/`):** Owns configuration validation, security headers (`helmet`), explicit CORS allowlisting (`credentials: true`), dependency readiness probes, and future authentication, authorization, and persistence rules.
- Cross-origin auth/CSRF mechanics and vote acknowledgement/durability boundaries are documented at baseline level in [ADR 0008](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md) and [ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md) and require final approval before implementing those features.

## Testing Foundations

- **Backend ([ADR 0006](./ADR/0006-backend-testing-vitest-supertest.md)):** Vitest + Supertest (`backend/tests/unit/`, `backend/tests/integration/`), verifying env validation, centralized error handling, and health/readiness endpoints without requiring live external databases.
- **Frontend ([ADR 0007](./ADR/0007-frontend-testing-vitest-rtl-msw.md)):** Vitest + React Testing Library + MSW (`msw/node` + `msw/http`), plus Playwright configuration and smoke test (`frontend/tests/e2e/`).

## Related Documentation & ADRs

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Database Design](./DATABASE_DESIGN.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [Socket.IO Events](./SOCKET_EVENTS.md)
- [Architecture Decision Records (ADRs)](./ADR/README.md)
  - [ADR 0001 — Mongoose](./ADR/0001-mongodb-access-layer-mongoose.md)
  - [ADR 0002 — node-redis](./ADR/0002-redis-client-node-redis.md)
  - [ADR 0003 — BullMQ](./ADR/0003-background-job-processing-bullmq.md)
  - [ADR 0004 — Tailwind CSS](./ADR/0004-frontend-styling-tailwind-css.md)
  - [ADR 0005 — Radix UI](./ADR/0005-accessible-component-primitives-radix-ui.md)
  - [ADR 0006 — Backend Testing](./ADR/0006-backend-testing-vitest-supertest.md)
  - [ADR 0007 — Frontend Testing](./ADR/0007-frontend-testing-vitest-rtl-msw.md)
  - [ADR 0008 — Cross-Origin Auth & CSRF](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md)
  - [ADR 0009 — Vote Durability Strategy](./ADR/0009-vote-acknowledgement-and-durability-strategy.md)
