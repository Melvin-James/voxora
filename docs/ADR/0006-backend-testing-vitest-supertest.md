# 0006: Backend Testing — Vitest and Supertest

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

`docs/PROJECT_SPECIFICATION.md` (Section 2.2, Section 13.1, and Section 22) requires choosing between Vitest and Jest for backend unit and integration testing, paired with Supertest for HTTP endpoint testing and Socket.IO client testing in later features.

## Alternatives Considered

- **Option A — Vitest + Supertest:** Fast native ESM and TypeScript execution without heavy `ts-jest`/Babel transform configuration, unified test runner across both frontend and backend, built-in mocking/spying (`vi`), and clean compatibility with Supertest for Express apps.
- **Option B — Jest + Supertest:** Widely established in Node.js projects, but introduces CJS/ESM interop friction with modern ESM packages and duplicates test tooling compared to the frontend's Vitest setup.

## Decision

Standardize on **Vitest** and **Supertest** for backend unit and HTTP integration testing.

## Consequences and Trade-offs

- **Pros:** Single consistent test runner and assertion/mocking API (`vitest`) across frontend and backend; fast TypeScript feedback loops; clean integration with Supertest against the Express `app` instance without binding an external port during HTTP tests.
- **Cons / Trade-offs:** Requires testing infrastructure boundaries carefully (e.g., ensuring Express/Mongoose/Redis modules can be tested in isolation without requiring live MongoDB Atlas or Redis credentials in unit/API-boundary tests).
- **Risk Mitigation:** Separate `app.ts` (Express app creation) from `server.ts` (HTTP server, Socket.IO, DB/Redis startup) so Supertest can test HTTP routes directly with controlled dependency probes/mocks, and organize tests under `backend/tests/unit/` and `backend/tests/integration/`.

## Implementation Implications

- Add `vitest`, `supertest`, and `@types/supertest` to `backend/package.json` devDependencies.
- Configure `backend/vitest.config.ts` with Node test environment and TypeScript resolution.
- Add initial tests proving health/readiness response behavior and centralized error/not-found handling without requiring external databases.
