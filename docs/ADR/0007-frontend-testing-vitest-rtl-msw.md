# 0007: Frontend Testing — Vitest, React Testing Library, and MSW

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

`docs/PROJECT_SPECIFICATION.md` (Section 2.1 and Section 13.2–13.3) calls for comprehensive frontend testing covering components, hooks, Redux Toolkit/RTK Query integration, realistic HTTP mocking, accessibility checks, and end-to-end browser flows.

## Alternatives Considered

- **Option A — Vitest + React Testing Library + MSW (+ Playwright for E2E):** Native Vite integration via Vitest, user-centric DOM/accessibility assertions via React Testing Library (`@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`), and network-level API mocking via Mock Service Worker (`msw/node`) so RTK Query fetches are tested through real `fetch` behavior rather than brittle module mocks.
- **Option B — Jest + mocked `fetch`/hook stubs:** Slower and disconnected from Vite's build/transform pipeline; stubbing RTK Query hooks directly hides serialization, cache, and error-handling bugs.

## Decision

Standardize on **Vitest**, **React Testing Library** (with `jsdom` and `@testing-library/jest-dom`), and **MSW** for frontend unit and integration testing, complemented by **Playwright** for end-to-end browser smoke and journey tests.

## Consequences and Trade-offs

- **Pros:** Tests share Vite's exact plugin/alias/TypeScript pipeline; MSW intercepts HTTP requests cleanly at the network boundary for RTK Query; React Testing Library encourages accessible semantic queries (`getByRole`, `getByLabelText`).
- **Cons / Trade-offs:** MSW v3 runs strictly in ESM on Node `>=22.12` and intercepts at the Node socket layer, requiring careful setup ordering (`server.listen()` in `beforeAll`, `resetHandlers()` in `afterEach`, `close()` in `afterAll`) and separate Playwright browser tests for full rendering/WebSocket checks.
- **Risk Mitigation:** Centralize Vitest + `jest-dom` + MSW server lifecycle setup in `frontend/tests/setup.ts` and keep Playwright tests isolated under `frontend/tests/e2e/`.

## Implementation Implications

- Configure `vitest` (`jsdom` environment, setup file) alongside Vite in `frontend/vite.config.ts` (or `vitest.config.ts`).
- Include `msw` (`msw/node` + `msw/http`), `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, and `@playwright/test` in `frontend/package.json` devDependencies.
- Add initial tests proving application rendering, basic React Router navigation, and MSW request handling, plus an initial Playwright smoke test.
