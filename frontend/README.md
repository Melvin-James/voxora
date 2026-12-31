# Voxora Frontend

The client-side web application for **Voxora**, built with React 19, TypeScript (strict mode), Vite 8, Tailwind CSS, Radix UI, Redux Toolkit, RTK Query, React Router, React Hook Form, Zod, React Hot Toast, and Socket.IO Client.

For full engineering standards, validation rules, and toast notification guidelines, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Render the responsive, accessible UI across desktop, tablet, and mobile viewports.
- Manage client routing (`LandingPage`, `StatusPage`, `RegisterPage`, `VerifyEmailPage`, `LoginPage`, protected `DashboardPage`, `NotFoundPage`) with lazy-loaded chunks and `ProtectedRoute` / `GuestOnlyRoute` guards.
- Enforce client-side validation with React Hook Form + Zod aligned with backend DTO rules.
- Maintain in-memory JWT access and CSRF tokens in Redux (`authSlice`), restore sessions silently via `HttpOnly` refresh cookies (`AuthBootstrap`), deduplicate concurrent `401` refreshes via an async mutex in `baseApi`, and manage authenticated Socket.IO connections (`useAuthenticatedSocket`).
- Render consistent top-center notifications through a single global `<Toaster position="top-center" />` in `AppProviders`.

## Technology Stack

- **Core:** React 19, TypeScript (strict mode), Vite 8, React Router
- **Styling & Accessible UI:** Tailwind CSS v4 (`@tailwindcss/vite`), CSS custom-property design tokens, Radix UI (`radix-ui`), React Hot Toast (`react-hot-toast`)
- **State & Networking:** Redux Toolkit, RTK Query, React Hook Form, Zod, Socket.IO Client
- **Quality & Testing:** ESLint, Prettier, Vitest, React Testing Library, MSW (`msw/node`), Playwright — see [ADR 0007](../docs/ADR/0007-frontend-testing-vitest-rtl-msw.md)

## Environment Variables

Copy `.env.example` to `.env` if overriding defaults locally. Never put secrets in `VITE_*` variables—all `VITE_*` variables are exposed to the browser bundle.

| Variable            | Description                                  | Default                        |
| ------------------- | -------------------------------------------- | ------------------------------ |
| `VITE_APP_NAME`     | Application title shown in UI                | `Voxora`                       |
| `VITE_API_BASE_URL` | Base URL for backend `/api/v1` HTTP requests | `http://localhost:4000/api/v1` |
| `VITE_SOCKET_URL`   | Base URL for Socket.IO server connection     | `http://localhost:4000`        |

## Available Scripts

- `npm run dev` — Start the Vite development server.
- `npm run build` — Run TypeScript type check and build production assets to `dist/`.
- `npm run typecheck` — Run strict `tsc --noEmit`.
- `npm run lint` — Run ESLint across TypeScript/TSX files.
- `npm run format` / `npm run format:check` — Format or check formatting with Prettier.
- `npm run test` — Run Vitest + React Testing Library + MSW unit/integration tests.
- `npm run test:e2e` — Run Playwright Chromium E2E tests against the isolated backend E2E harness (`backend/tests/e2e/testAuthServer.ts`) and `vite preview` (build frontend first via `npm run build`).

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [Architecture Overview](../docs/ARCHITECTURE.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
- [Auth Implementation Report](../docs/reports/AUTH_IMPLEMENTATION_REPORT.md)
