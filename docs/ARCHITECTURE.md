# Voxora Architecture Overview

This document summarizes the implemented architecture and settled baseline decisions for **Voxora**.

For the authoritative engineering baseline and standards, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## Architecture Overview

Voxora is structured as a TypeScript full-stack web application with explicit client/server boundaries:

- **Frontend (`frontend/`):** React 19 + TypeScript SPA built with Vite 8, styled with **Tailwind CSS** ([ADR 0004](./ADR/0004-frontend-styling-tailwind-css.md)) and **Radix UI** primitives ([ADR 0005](./ADR/0005-accessible-component-primitives-radix-ui.md)), validated with **React Hook Form + Zod**, notified via a single global top-center **React Hot Toast** `<Toaster />`, managed via **Redux Toolkit & RTK Query**, and planned for deployment on **Vercel**.
- **Backend (`backend/`):** Node.js + Express 5 + Socket.IO modular monolith server, planned for deployment on **Render**.
- **Primary Durable Database:** **MongoDB Atlas** accessed through **Mongoose** ([ADR 0001](./ADR/0001-mongodb-access-layer-mongoose.md)).
- **Redis & Background Jobs:** Managed Upstash Redis accessed via **`node-redis`** ([ADR 0002](./ADR/0002-redis-client-node-redis.md)) for centralized rate limiting, immediate JWT revocation, temporary email OTP challenges ([ADR 0011](./ADR/0011-redis-temporary-email-otp-storage.md)), and single-use password-reset grants ([ADR 0012](./ADR/0012-password-reset-otp-and-grant-strategy.md)), plus **BullMQ** using BullMQ's `node-redis` adapter ([ADR 0003](./ADR/0003-background-job-processing-bullmq.md)).
- **Transactional Email:** **Nodemailer** over **Brevo SMTP relay** (`smtp-relay.brevo.com:587`, STARTTLS) isolated behind the `EmailProvider` abstraction ([ADR 0010](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)).

## Modular Monolith Backend Architecture

Layout under `backend/src/`:

- `config/env.ts` — Zod-validated startup configuration (HTTP, CORS, MongoDB, Redis, JWT/OTP/CSRF/Cookie, Brevo SMTP, and rate-limit settings).
- `common/` — HTTP constants, centralized API routes & error codes, typed `AppError` hierarchy (`UnauthorizedError`, `ForbiddenError`, `ConflictError`, `TooManyRequestsError`, `ServiceUnavailableError`), standardized `sendSuccess`/`sendError` envelopes, email normalization/masking utilities, and Zod `validateRequest` middleware.
- `database/` — `mongooseClient.ts` and `redisClient.ts` (Upstash TLS-compatible `node-redis` lifecycle & readiness probes).
- `infrastructure/`:
  - `logger/` — Pino structured logger redacting credentials, cookies, tokens, OTPs, and SMTP secrets.
  - `email/` — `EmailProvider` contract, HTML/plain-text Voxora OTP template, `BrevoSmtpEmailProvider`, and `MockEmailProvider`.
  - `rateLimit/` — Atomic Lua `RedisRateLimiter` (`node-redis`), bounded `InMemoryRateLimiter` (non-prod unconfigured Redis only), Express `createRateLimitMiddleware` (IP + normalized email + user buckets with `Retry-After`), and `SocketRateLimiter` (handshake IP, per-user, per-socket).
  - `queue/` — BullMQ `node-redis` integration.
  - `socket/` — Authenticated Socket.IO server (`createSocketServer`) enforcing origin checks, shared `TokenService` JWT + Redis revocation + authoritative `authVersion` verification, and event rate limits.
- `middleware/` — Request ID correlation logging (`pino-http`), 404 handler, and centralized Express error handler (`Retry-After` on `429`).
- `modules/health/` — Liveness and readiness probes.
- `modules/auth/` — Complete authentication, purpose-isolated Redis Lua email OTP storage (`OtpStore` / `RedisOtpStore`), single-use Redis password-reset grant (`PasswordResetGrantStore`), persistent per-user `authVersion` credential validation, refresh-token rotation with reuse detection, `logout`/`logout-all`, CSRF middleware, and Mongoose user/session repositories.
- `modules/rooms/` — Room creation, CSPRNG `VX-XXXXXX` code generation and normalization, MongoDB transactional membership creation/join/leave ([ADR 0013](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md)), owner leave restrictions, non-N+1 `$lookup` My Rooms aggregation, and Redis create/join rate limiting.
- `modules/polls/` — Poll lifecycle management (`draft -> active -> closed`), atomic single-document conditional lifecycle updates (`findOneAndUpdate` guarded by `roomId`, `status`, and retained `options._id`), stable `ObjectId` option preservation across draft edits, owner-only management vs member read access via `RoomMembershipReader`, newest-first cursor pagination, and batched creator display name projection.

Domain feature modules (`votes`, `chat`, `notifications`) remain pending future feature branches.

## Frontend Architecture

Layout under `frontend/src/`:

- `app/` — Zod-validated `VITE_*` config, `AppProviders` (Redux `Provider`, `AuthBootstrap`, single global `top-center` `<Toaster />`), lazy-loaded `router` with `ProtectedRoute` and `GuestOnlyRoute` guards, and Redux `store` (`authSlice`, `uiSlice`, `baseApi`).
- `components/` — Atomic Design UI components (`Button`, `Badge`, `Input`, `PasswordInput`, `OtpCodeInput`, `RoomCodeInput`, `RouteFallback`, `FormField`, `PageHeader`, `EmptyState`, `ConfirmDialog`, `ArchitectureDialog`, `AppHeader`, `PageContainer`).
- `features/auth/` — `authSlice` (strictly in-memory `accessToken`, `csrfToken`, and transient `pendingVerification`), `authApi` (RTK Query endpoints + session restore), `authSchemas` (Zod schemas matching backend policy), `apiError` field-mapping helpers, and route guards.
- `features/rooms/` — `roomsApi` (RTK Query endpoints with cache seeding and optimistic list updates), `roomSchemas` (Zod validation + code normalization), `CreateRoomDialog`, `JoinRoomDialog`, `RoomForm`, `RoomList`, `RoomCard`, and clipboard helpers.
- `features/polls/` — `pollsApi` (RTK Query endpoints reusing `'Polls'` tags with serialized cursor-merge pagination and direct cache synchronization), `pollSchemas` (Zod + duplicate option validation matching backend limits), `RoomPollsSection`, `PollList`, `PollCard`, `PollForm`, `CreatePollDialog`, `EditPollDialog`, `PollOptionField`, and `PollStatusBadge`.
- `services/api/baseApi.ts` — Centralized `fetchBaseQuery` (`credentials: 'include'`, Bearer + CSRF header injection, and `WeakMap`-scoped async refresh mutex on eligible `401` responses).
- `services/socket/` & `hooks/useAuthenticatedSocket.ts` — Lazy `autoConnect: false` Socket.IO client connecting only when authenticated and disconnecting cleanly on logout.
- `pages/` — `LandingPage`, `StatusPage`, `RegisterPage`, `VerifyEmailPage`, `LoginPage`, `ForgotPasswordPage`, `DashboardPage`, `RoomsPage`, `JoinRoomPage`, `RoomDetailPage`, and `NotFoundPage`.

## Testing Foundations

- **Backend ([ADR 0006](./ADR/0006-backend-testing-vitest-supertest.md)):** Vitest + Supertest + `socket.io-client`.
- **Frontend ([ADR 0007](./ADR/0007-frontend-testing-vitest-rtl-msw.md)):** Vitest + React Testing Library + MSW (`msw/node`) + Playwright Chromium E2E tests (`frontend/tests/e2e/`).

## Related Documentation & ADRs

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Database Design](./DATABASE_DESIGN.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [Socket.IO Events](./SOCKET_EVENTS.md)
- [Authentication Implementation Report](./reports/AUTH_IMPLEMENTATION_REPORT.md)
- [ADR 0008 — Cross-Origin Auth & CSRF](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md)
- [ADR 0010 — Email OTP Delivery & Rate Limiting](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)
- [ADR 0011 — Redis Temporary Email OTP Storage](./ADR/0011-redis-temporary-email-otp-storage.md)
- [ADR 0012 — Password Reset OTP Isolation & Grant Strategy](./ADR/0012-password-reset-otp-and-grant-strategy.md)
- [ADR 0013 — Room Code Generation, Membership Transactions & Owner Leave](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md)
