# Voxora — Technical Implementation Report

**Project Title:** Voxora — Real-Time Polling and Chat Application  
**Project Type:** Full-Stack Real-Time Interactive Web Application (Modular Monolith + React SPA)  
**Technology Stack:** TypeScript, React 19, Vite 8, Redux Toolkit / RTK Query, Tailwind CSS v4, Radix UI, Express 5, Socket.IO 4.8, MongoDB Atlas (Mongoose 9), Redis (`node-redis` 6.4), BullMQ 6.9, Argon2id, `jose`, Brevo Transactional Email HTTPS API (native `fetch`), Vitest, Supertest, MSW, Playwright  
**Repository Baseline Authoritative Spec:** [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md)

---

## Table of Contents

1. [Project Overview and Report Purpose](#1-project-overview-and-report-purpose)
2. [Executive Summary](#2-executive-summary)
3. [Original 72-Hour Assignment Requirements and Traceability](#3-original-72-hour-assignment-requirements-and-traceability)
4. [Requirements Beyond the Original Assignment](#4-requirements-beyond-the-original-assignment)
5. [System Architecture](#5-system-architecture)
6. [Frontend Implementation](#6-frontend-implementation)
7. [Backend Implementation](#7-backend-implementation)
8. [Authentication and Security Implementation](#8-authentication-and-security-implementation)
9. [Room Management Implementation](#9-room-management-implementation)
10. [Poll Management Implementation](#10-poll-management-implementation)
11. [Voting System Implementation](#11-voting-system-implementation)
12. [Real-Time Chat Implementation](#12-real-time-chat-implementation)
13. [Database and Data Management](#13-database-and-data-management)
14. [Redis and Background Processing](#14-redis-and-background-processing)
15. [User Interface and Experience](#15-user-interface-and-experience)
16. [Testing and Verification](#16-testing-and-verification)
17. [Challenges Faced and Technical Solutions](#17-challenges-faced-and-technical-solutions)
18. [Limitations and Future Improvements](#18-limitations-and-future-improvements)
19. [Conclusion](#19-conclusion)

---

## 1. Project Overview and Report Purpose

**Voxora** (_"Every Voice Matters."_) is a real-time audience polling and collaborative room discussion platform. Its core objective is to let authenticated participants create or join persistent rooms, run structured single-choice polls with server-enforced integrity and strict result visibility guarantees, and discuss topics in real time with durable message history, presence tracking, and typing indicators.

This report documents the implemented architecture, data models, security mechanisms, real-time protocols, test coverage, technical trade-offs, and verified build/test evidence observed directly in the repository source code. It is written for technical review, academic/project evaluation, and developer onboarding ahead of the upcoming CI/CD and production deployment stage.

> **Contributor / Institutional Metadata:** Student, author, supervisor, institutional, and submission metadata are intentionally left unassigned (`<TBD>`) because none are declared in the repository.

---

## 2. Executive Summary

Voxora was engineered as a strict TypeScript full-stack system separating client presentation (`frontend/`) from an HTTP + Socket.IO + worker backend modular monolith (`backend/`):

- **What was built:** Complete end-to-end authentication (registration with Brevo email OTP verification, login/logout, session refresh rotation, cross-origin CSRF protection, forgot/reset password, global session revocation via `authVersion`), transactional room management with human-friendly `VX-XXXXXX` join codes, owner-managed poll lifecycles (`draft -> active -> closed`), ACID single-choice voting paired with Redis contiguous-watermark projection and BullMQ recovery, and idempotent real-time room chat with cursor history, edit/soft-delete controls, presence, and typing indicators.
- **Architectural approach:** MongoDB Atlas serves as the authoritative durable system of record across `7` collections (`users`, `refresh_sessions`, `rooms`, `room_members`, `polls`, `votes`, `messages`), while Redis (`node-redis`) handles ephemeral OTPs, single-use password-reset grants, token revocations, atomic rate limits, bounded poll result caches, presence/typing state, and BullMQ reconciliation queues.
- **Verification outcome:** During this documentation pass, backend static checks, build, and Vitest unit/integration + real Redis Lua tests (`38` files, `137` tests) passed; frontend TypeScript, ESLint, Prettier, Vitest (`8` files, `22` tests), production build, and Playwright Chromium E2E tests (`8` journeys) passed on isolated local runs (with intermittent timing sensitivity noted in Section 16). CI/CD pipelines, Render/Vercel hosting, editable user profiles, and chat notification mute preferences remain unimplemented or planned.

---

## 3. Original 72-Hour Assignment Requirements and Traceability

The original _"Real-time Polling Application with Chat Feature - MERN - 72H"_ assignment defined a focused real-time MERN polling and chat prompt, which [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md) expanded into a production-structured room architecture. _(Note: No original assignment PDF file is checked into the repository; traceability below maps the core assignment categories established in project context against verified repository evidence.)_

### 3.1 Assignment Requirements Traceability Table

| Assignment Area / Requirement                                                                           | Implementation in Voxora                                                                                                                                                                                                                                                   | Verification / Evidence                                                                                                                                                                      | Status                       |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **1. Project setup** (MERN TypeScript repo, package scripts, linting/formatting, env templates)         | `backend/` & `frontend/` TypeScript workspaces, ESLint, Prettier, `.env.example` templates, Vite 8 + Express 5 bootstrap                                                                                                                                                   | `npm run typecheck`, `lint`, `format:check`, `build` passed in both apps                                                                                                                     | **Implemented and verified** |
| **2. Client-side interface** (Responsive React UI for polls, voting, chat, routing)                     | React 19 SPA with Vite, Tailwind CSS v4 tokens, Radix UI dialogs, Redux Toolkit/RTK Query, lazy-loaded routes (`LandingPage`, `RoomsPage`, `RoomDetailPage`, etc.)                                                                                                         | Vitest + RTL + MSW tests (`8` files / `22` tests) + Playwright Chromium suite (`8` E2E specs)                                                                                                | **Implemented and verified** |
| **3. Real-time voting system** (Create/vote polls cleanly, live tally updates, single vote enforcement) | Owner poll CRUD + `draft`/`active`/`closed` transitions; single-choice ACID vote TX + `{ pollId, userId }` unique index + Redis Lua projection + `poll:results:updated`                                                                                                    | Backend poll/vote unit, Supertest, Socket, and Redis Lua integration tests + `polls.spec.ts` & `voting.spec.ts` E2E _(live Atlas TX runtime not re-run in this doc pass)_                    | **Implemented and verified** |
| **4. Real-time chat** (Live room chat delivery, typing indicator, room isolation)                       | Socket.IO `chat:message:send`/`new` + HTTP fallback + Redis Lua presence & throttled/expiring typing indicators                                                                                                                                                            | `chatServiceAndPresence.test.ts`, `redisChatState.test.ts`, `chat.test.ts`, `chatSocket.test.ts`, frontend `chat.test.tsx`, `chat.spec.ts` E2E                                               | **Implemented and verified** |
| **5. Data management** (MongoDB models, indexes, validation, Redis state)                               | `7` Mongoose collections with unique/compound/TTL indexes, Zod strict validation, Redis Lua scripts for OTPs, rate limits, poll results, chat ephemeral state                                                                                                              | Schema validation unit tests, repository in-memory/contract suites, real Redis Lua integration suites _(live Atlas execution outside this pass)_                                             | **Implemented and verified** |
| **6. Authentication & user management** (Register, login, session security, access control)             | Registration, Brevo HTTPS API OTP verification, Argon2id hashing, `HS256` JWTs + rotating `HttpOnly` refresh cookies, CSRF, `authVersion`, forgot/reset password, room membership guards                                                                                  | `authService.test.ts`, `tokenAndCsrf.test.ts`, `auth.test.ts`, `authRedisFlow.test.ts`, `redisOtpStore.test.ts`, `authForms.test.tsx`, `auth.spec.ts` E2E _(email HTTP calls mocked in automated tests)_ | **Implemented and verified** |
| **7. Styling & user experience** (Consistent design tokens, responsive layout, feedback/toasts, states) | CSS design tokens (`#5B5CE2` primary, `#16A6A1` accent), responsive grid layouts, loading skeletons, inline & React Hot Toast feedback, ARIA attributes                                                                                                                    | React Testing Library suites + Playwright E2E multi-user UI journeys                                                                                                                         | **Implemented and verified** |
| **8a. Optional bonus: Edit & delete chat messages**                                                     | Author-only `PATCH` / `chat:message:edit` (`editedAt`) and soft `DELETE` / `chat:message:delete` (`deletedAt`, redacted content) with Socket broadcasts                                                                                                                    | Backend `chat.test.ts`, `chatSocket.test.ts`, frontend `chat.test.tsx`, `chat.spec.ts` E2E                                                                                                   | **Implemented and verified** |
| **8b. Optional bonus: Persistent user profiles & message history**                                      | **Message history** persisted in `messages` with cursor pagination (`GET /api/v1/rooms/:roomId/messages`). **User profile** stores read-only identity (`displayName`, `email`, `status`) shown via `/api/v1/auth/me` & `DashboardPage`; profile editing/avatars are absent | Chat history pagination verified in integration & E2E suites; code inspection confirms no `PATCH /auth/me` or profile update route/form                                                      | **Partially implemented**    |
| **8c. Optional bonus: Muting or disabling chat notifications**                                          | Global `react-hot-toast` helper handles action/error feedback only; incoming chat messages do not trigger toast/sound alerts; no mute toggle or `notification_preferences` collection exists                                                                               | Source-wide search confirmed no mute/notification preference API, model, or UI control exists                                                                                                | **Not implemented**          |
| **9. Required deliverables** (README, Technical Report, CI/CD, Deployment, OpenAPI, Load tests)         | Complete root [README.md](../README.md) & `docs/TECHNICAL_IMPLEMENTATION_REPORT.md` delivered here; Markdown API/Socket/DB/ADR docs exist. GitHub Actions CI/CD, Render/Vercel deployments, OpenAPI spec, and `k6` scripts remain unconfigured                             | README & technical report verified against codebase in this pass; `.github/workflows/` holds only `.gitkeep`; no OpenAPI/deployment manifests exist                                          | **Partially implemented**    |

---

## 4. Requirements Beyond the Original Assignment

Compared with a minimal single-page polling + chat assignment, Voxora implements substantial additional architecture driven by [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md) and ADRs `0008`–`0013`:

1. **Email OTP Verification & Password Recovery:** Registration puts accounts into `pending_verification` until a 6-digit HMAC-hashed OTP sent via Brevo Transactional Email HTTPS API is verified atomically in Redis Lua. Separate purpose-isolated `password_reset` OTPs authorize single-use SHA-256 grants (`PasswordResetGrantStore`) before atomic password mutation.
2. **Hardened Session & Token Revocation Model:** In-memory access JWTs paired with rotating `HttpOnly` refresh cookies (`familyId` reuse revocation), double-submit + `Origin`-checked CSRF, Redis `jti`/user cutoffs, and persistent `authVersion` checks shared across HTTP and Socket.IO.
3. **Multi-Room Workspace Isolation (`VX-XXXXXX`):** Users create isolated persistent rooms via MongoDB ACID transactions, share human-friendly CSPRNG joining codes, list spaces via `$lookup` aggregations, and obey strict sole-owner vs multi-member leave rules.
4. **Formal Poll Lifecycle & Draft Option Identity Preservation:** Polls separate preparation (`draft`, editable with preserved option ObjectIds) from voting (`active`, immutable options) and archival (`closed`).
5. **Dual-Layer Voting Durability & Visibility Controls:** Rather than mutating unverified counters in memory or exposing premature tallies, accepted votes advance `Poll.eventSequence` inside MongoDB ACID transactions alongside unique `Vote` inserts, update bounded Redis hashes via contiguous-watermark Lua scripts, trigger BullMQ `vote-reconciliation` jobs on gaps, and enforce role/vote-aware result visibility on the server.
6. **Idempotent Chat Persistence & Multi-Tab Ephemeral State:** Chat uses `clientMessageId` unique idempotency to survive socket timeouts/retries and tracks multi-tab socket presence and ZSET/Hash auto-expiring typing indicators in Redis.

---

## 5. System Architecture

Voxora is structured as a **modular monolith** in `backend/` coupled with a domain-sliced SPA in `frontend/`.

### 5.1 Architectural Topology

```mermaid
flowchart TB
    subgraph Client["Frontend SPA (React 19 + Vite 8)"]
        UI["Pages & Feature Components<br/>(Atomic Design + Radix UI + Tailwind v4)"]
        Store["Redux Toolkit Store<br/>authSlice (in-memory JWT/CSRF) · uiSlice · RTK Query baseApi"]
        SockClient["Socket.IO Client<br/>(useAuthenticatedSocket · useRoomSocketSubscription)"]
        UI --> Store
        UI --> SockClient
    end

    subgraph Monolith["Backend Modular Monolith (backend/src/server.ts)"]
        ExpressApp["Express 5 App (app.ts)<br/>Helmet · CORS · 100kb Parser · Pino Request Logger"]
        AuthMW["Auth & Security Layer<br/>TokenService (authVersion) · CsrfProtection · Zod · RedisRateLimiter"]
        Modules["Domain Modules<br/>health · auth · rooms · polls · votes · chat"]
        SockSrv["Socket.IO Server (socketServer.ts)<br/>Handshake Auth · Event Rate Limits · Room Channels"]
        QueueWorker["BullMQ Queue & Worker<br/>(vote-reconciliation, concurrency: 2)"]

        ExpressApp --> AuthMW --> Modules
        Modules -.->|"Event Callbacks / Realtime Publishers"| SockSrv
        Modules -.->|"On Sequence Gap / Miss"| QueueWorker
        QueueWorker -->|"reconcilePollResults"| Modules
    end

    MongoDB[("MongoDB Atlas Replica Set<br/>users · refresh_sessions · rooms · room_members<br/>polls · votes · messages")]
    Redis[("Redis / Upstash Redis (node-redis)<br/>OTPs & Reset Grants · Revocation · Rate Limits<br/>Poll Results Hash · Room Presence & Typing · BullMQ")]
    Brevo["Brevo Transactional Email HTTPS API<br/>(api.brevo.com/v3/smtp/email · HTTPS 443)"]

    Store -->|"HTTPS + Credentials + X-CSRF-Token + Bearer"| ExpressApp
    SockClient <-->|"WebSocket / Polling + auth.token"| SockSrv
    Modules -->|"Mongoose ODM & ACID Transactions"| MongoDB
    Modules -->|"Atomic Lua & Keys"| Redis
    Modules -->|"Native fetch + AbortSignal.timeout"| Brevo
    QueueWorker -->|"BullMQ node-redis Adapter"| Redis
    SockSrv -->|"Handshake JWT + Membership + Ephemeral Lua"| Redis
```

### 5.2 Why Modular Monolith Architecture Fits Voxora

- **Atomic cross-module coordination without distributed overhead:** In `backend/src/server.ts`, the composition root instantiates `authModule`, `roomsModule`, `votesModule`, `pollsModule`, and `chatModule` and connects them via narrow interfaces and callbacks (`RoomMembershipReader`, `onPollPublished`, `onPollClosed`, `onMemberLeftRoom`, `PollRealtimePublisher`, `ChatRealtimePublisher`). Avoided circular dependencies mean each module remains isolated and unit-testable without running separate HTTP/gRPC microservices.
- **Shared memory & single-flight guarantees:** Coalescing concurrent MongoDB snapshot rebuilds (`VoteService.inFlightRebuilds`) and managing typing expiry timers cleanly within the same process avoids inter-service network serialization overhead while still persisting critical durable state in MongoDB Atlas and coordination state in Redis.
- **Future horizontal separation path:** Because BullMQ queue/worker wiring and Redis-backed pub/state already decouple heavy reconciliation and ephemeral caches, the reconciliation worker could later be extracted to a standalone worker process without redesigning module business logic.

---

## 6. Frontend Implementation

The frontend application resides in [frontend/src/](../frontend/src/) and emphasizes type safety, clear state ownership, and clean separation between transport caches and presentation components.

### 6.1 Routing, Guards, and Code Splitting

Routes are defined in [router.tsx](../frontend/src/app/router/router.tsx) with lazy-loaded route chunks from `lazyPages.tsx` wrapped in `AppLayout`:

- **Public routes:** `/` (`LandingPage`), `/status` (`StatusPage`), `*` (`NotFoundPage`).
- **Guest-only routes (`GuestOnlyRoute`):** `/register`, `/verify-email`, `/login`, `/forgot-password`.
- **Authenticated routes (`ProtectedRoute`):** `/dashboard`, `/rooms`, `/rooms/join`, `/rooms/:roomId`.

### 6.2 State Management, Auth Lifecycle, and Refresh Mutex

- **Redux Store ([store.ts](../frontend/src/app/store/store.ts)):** Combines `baseApi.reducer`, `authReducer` (`status`, `user`, `accessToken`, `csrfToken`, pending verification metadata), and `uiReducer` (`socketStatus`).
- **Zero Persistent Token Storage:** Access and CSRF tokens reside exclusively in Redux memory (never `localStorage`, `sessionStorage`, or IndexedDB). On initial app load, `AuthBootstrap` calls `/auth/refresh` using the `HttpOnly` cookie to silently restore authenticated sessions across reloads.
- **RTK Query Refresh Serialization ([baseApi.ts](../frontend/src/services/api/baseApi.ts)):** Protected requests attach `Authorization: Bearer <accessToken>` and `X-CSRF-Token` headers. When concurrent requests hit `401`, `runRefreshWithMutex` (keyed per dispatch via a `WeakMap`) ensures only one CSRF fetch + `POST /auth/refresh` flight executes before retrying queued requests or clearing auth state cleanly.

### 6.3 Real-Time Socket Lifecycle & Live Cache Reconciliation

- **[useAuthenticatedSocket.ts](../frontend/src/hooks/useAuthenticatedSocket.ts):** Connects the singleton `socketClient.ts` (`autoConnect: false`, `withCredentials: true`, `transports: ['websocket', 'polling']`) only when `authStatus === 'authenticated'` with a valid in-memory bearer token, updating `uiSlice.socketStatus` and disconnecting immediately on logout or unauthenticated state.
- **[useRoomSocketSubscription.ts](../frontend/src/hooks/useRoomSocketSubscription.ts):** Emits `room:join` on entering `/rooms/:roomId` and `room:leave` cleanly on unmount; tracks disconnects so subsequent reconnects trigger RTK Query tag invalidation (`Polls` and `ChatMessages`) to recover missed events, and handles server eviction (`ROOM_ACCESS_DENIED` on `room:error`).
- **Poll Cache Patching ([useRoomPollSocket.ts](../frontend/src/features/polls/useRoomPollSocket.ts)):** Listens for `poll:results:updated`, updates cached `getPollResults` drafts only when `payload.resultVersion` advances monotonically, prevents premature result display by triggering authoritative refetches if entitlement metadata mismatches, and synchronizes closed status across room poll lists.
- **Chat Optimistic UI & Cache Sync ([useRoomChatSocket.ts](../frontend/src/features/chat/useRoomChatSocket.ts)):** Generates UUID `clientMessageId` per send attempt, inserts an optimistic `sending` message into RTK Query cache, falls back from Socket.IO ack timeouts (`8000ms`) or disconnects to HTTP `POST /messages`, reconciles duplicate acknowledgements vs incoming `chat:message:new` broadcasts by ID/`clientMessageId`, tracks idle/throttled typing emitters (`1500ms` throttle, `3000ms` idle stop), and cleans up typing status on send or unmount.

### 6.4 Forms, Validation, Error Handling & UI Patterns

- Forms use **React Hook Form** with `@hookform/resolvers` and feature-specific **Zod** schemas (`authSchemas.ts`, `roomSchemas.ts`, `pollSchemas.ts`, `chatSchemas.ts`) synchronized with backend validation bounds.
- Backend `400 VALIDATION_ERROR` field details map back onto form inputs via `mapValidationErrorsToForm`; transport/5xx/rate-limit errors surface via `react-hot-toast` (`lib/toast.ts`) with deduplicated `TOAST_IDS`.
- All data-driven views (`RoomsPage`, `RoomDetailPage`, `RoomPollsSection`, `ChatPanel`) implement explicit loading skeletons (`aria-busy="true"`), alert error recovery banners (`role="alert"` + retry button), and empty states.

---

## 7. Backend Implementation

The backend implements a strict layered modular monolith (`routes -> middleware -> controller -> service -> repository -> model`) separated cleanly between Express app assembly and runtime orchestration.

### 7.1 Express App Setup & Central Cross-Cutting Infrastructure

- **[app.ts](../backend/src/app.ts):** Disables `x-powered-by`, configures `trustProxy`, mounts `helmet()`, applies strict allowlisted `cors()` (`credentials: true`, rejecting disallowed origins with `403 CORS_FORBIDDEN`), bounds JSON/urlencoded bodies to `100kb`, parses cookies via `cookie-parser`, attaches `createRequestLogger` (`pino-http`), mounts module routers under `/api/v1/{health,auth,rooms}`, and ends with `notFoundHandler` and `createErrorHandler`.
- **[server.ts](../backend/src/server.ts):** Validates environment via `validateEnv`, connects MongoDB (`connectMongoDB`) and Redis (`connectRedis` + `configureBullMQRedisFactory`), composes `auth`, `rooms`, `votes` (plus BullMQ `vote-reconciliation` queue/worker when Redis is configured outside non-injected tests), `polls`, and `chat` modules, binds the HTTP + Socket.IO servers, and handles `SIGINT`/`SIGTERM` with a timeout-guarded shutdown sequence (`SHUTDOWN_TIMEOUT_MS`, default `10000ms`):
  1. `closeSocketServer`
  2. `closeHttpServer`
  3. `chatModule.presenceTypingService.dispose()` (clears in-process typing expiry timers)
  4. `closeBullMQWorkers`
  5. `closeBullMQQueues`
  6. `disconnectRedis`
  7. `disconnectMongoDB`

### 7.2 Validation, Error Mapping, DTO Boundaries & Logging

- **Configuration Validation ([env.ts](../backend/src/config/env.ts)):** Validates all server, DB, Redis, secret length (`>=32` chars in `development`/`production`), Brevo HTTPS email (`BREVO_API_KEY`, `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`, `BREVO_API_TIMEOUT_MS`), and 26 rate-limit rule pairs at boot via `EnvValidationError` without echoing secrets.
- **Boundary Validation (`validateRequest` + Zod):** Validates `params`, `query`, and `body` using `z.strictObject` (rejecting unknown keys), strips/normalizes inputs (`normalizeEmail`, `normalizeRoomCode`), stores parsed values in `res.locals.validated`, and formats validation issues consistently via `formatZodIssues`.
- **Error Hierarchy ([AppError.ts](../backend/src/common/errors/AppError.ts) & [errorHandler.ts](../backend/src/middleware/errorHandler.ts)):** Subclasses (`BadRequestError`, `ValidationError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `TooManyRequestsError` adding `Retry-After`, `ServiceUnavailableError`) serialize through `sendError`; unexpected 500 errors hide internal stack/details in `production`.
- **Redacted Logging ([logger.ts](../backend/src/infrastructure/logger/logger.ts)):** Pino redacts authorization headers, cookies, CSRF tokens/headers, passwords, password hashes, OTPs, reset tokens, message content, Brevo API keys/headers, email HTML/text content, and database/Redis URIs (`[REDACTED]`).
- **Pragmatic SOLID Adherence:** Controllers translate transport inputs/outputs without touching persistence; services inject narrow contracts (`OtpStore`, `PasswordResetGrantStore`, `TokenRevocationStore`, `RateLimiter`, `EmailProvider`, `VoteResultsStore`, `ChatEphemeralStateStore`, domain repositories, plus in-memory implementations enabling deterministic unit/HTTP/E2E testing). Repositories map Mongoose lean/hydrated records into typed domain entities before services emit explicit Response DTOs—avoiding accidental document leaks while also avoiding unnecessary abstractions where classes have a single stable collaboration path (controllers, `OtpService`, `PasswordService`).

---

## 8. Authentication and Security Implementation

Authentication spans [backend/src/modules/auth/](../backend/src/modules/auth/) alongside HTTP middleware and shared Socket.IO verification.

### 8.1 Registration & Mandatory Email OTP Verification

1. `POST /api/v1/auth/register` validates `displayName`, normalized `email`, strong `password` (`8`–`128` chars requiring upper, lower, digit, special char), and `confirmPassword`.
2. Creates a `pending_verification` user with Argon2id hash (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`). Repeated unverified registrations reuse/refresh challenge state cleanly while verified conflicts return `409 EMAIL_ALREADY_REGISTERED`.
3. `OtpService` generates a 6-digit OTP via `crypto.randomInt(0, 1_000_000)` and stores only `HMAC-SHA256(OTP_HMAC_SECRET, "registration:<normalizedEmail>:<otp>")` inside Redis Hash `voxora:auth:otp:<userId>` (`600s` TTL, max `5` attempts) with separate resend metadata at `voxora:auth:otp:meta:<userId>` (`60s` cooldown, max `5` resends).
4. Brevo HTTPS API (`BrevoHttpEmailProvider`, `POST https://api.brevo.com/v3/smtp/email` with `AbortSignal.timeout`) sends the HTML/plain-text OTP email. On new-user email or Redis failure, pending user records and OTP keys are rolled back; on resend email failure, CAS rollback (`challengeId` / `metaNonce`) restores the prior valid challenge without eating the user's cooldown.
5. `POST /api/v1/auth/verify-email` invokes single-key Lua script `VERIFY_AND_CONSUME_LUA` (checking TTL deadline + max attempts + constant-time hash comparison -> atomic `DEL` on match or lockout). If MongoDB user activation fails post-Redis consumption, resend cooldown is cleared and `503` guides safe `resend_verification` recovery.

### 8.2 Sessions, Rotation, CSRF, and Authentication Versioning (`authVersion`)

- **Token Storage & Rotation:** Successful verification/login creates an authoritative `authVersion`-bound snapshot (`0` default; legacy users missing `authVersion` treated as `0`), signs an `HS256` JWT (`sub`, `jti`, `iss`, `aud`, `authVersion`, `iat`, `exp` = `900s`), sets `HttpOnly` `voxora_refresh` (`Path=/api/v1/auth`, `7d` HMAC-SHA256 hashed in `refresh_sessions` with `familyId`) and HMAC-signed `HttpOnly` `voxora_csrf` cookies (`SameSite=Lax` in dev, `SameSite=None; Secure` in prod unless overridden), and returns `{ user, accessToken, csrfToken }`.
- **Refresh Reuse & Version Protection:** `POST /api/v1/auth/refresh` checks CSRF + Origin allowlist, validates `existingSession.authVersion === currentUserAuthVersion` before and after atomic rotation, preserves `existingSession.authVersion` on replacement sessions (never silently upgrading a stale session), and revokes the entire `familyId` if an already-rotated token is replayed (`401 REFRESH_TOKEN_REUSED`).
- **Central Authoritative Verification ([token.service.ts](../backend/src/modules/auth/services/token.service.ts)):** Both `authenticateHttp` and Socket.IO handshakes invoke `TokenService.verifyAccessToken`, validating signature, issuer/audience, valid integer `authVersion >= 0`, Redis `auth:revoked:jti:{jti}` and `auth:revoked:user:{userId}` timestamps, and exact equality against authoritative MongoDB `authVersion` (`AuthVersionReader`, failing closed `503` if lookup errors).
- **Login / Refresh Race Safety:** Login uses `authVersion` from the exact user snapshot whose Argon2id password verified (never re-fetching afterwards), preventing slow logins overlapping password reset from minting fresh-version tokens with an old password.

### 8.3 Forgot Password & Secure Single-Use Password Reset

1. `POST /api/v1/auth/forgot-password` & `POST /api/v1/auth/resend-password-reset-otp` return anti-enumeration `202 Accepted` responses for active/verified, pending, or nonexistent emails alike, issuing purpose-isolated OTPs at `voxora:auth:otp:password_reset:<userId>` only for active verified users.
2. `POST /api/v1/auth/verify-password-reset-otp` verifies the OTP atomically and issues a `32`-byte CSPRNG `resetToken` returned once in JSON while persisting only its SHA-256 hash at `voxora:auth:password-reset:grant:<userId>` (`300s` TTL, Lua atomic consume).
3. `POST /api/v1/auth/reset-password` validates active/verified user status -> consumes the Redis reset grant atomically **before** running expensive Argon2id hashing -> computes the new Argon2id hash -> performs one atomic guarded MongoDB update matching `{ _id, emailVerified: true, status: 'active' }` (`$set: { passwordHash }, $inc: { authVersion: 1 }`) -> clears residual reset keys -> runs defense-in-depth `refreshSessionRepository.revokeAllForUser` + `revokeUserTokensBefore`. Even if Redis cleanup throws afterwards, old tokens and refresh sessions fail `authVersion` checks immediately.

### 8.4 HTTP & Socket Rate Limiting

Central `RedisRateLimiter` runs a single atomic Lua `INCR` + `PEXPIRE` / `PTTL` script over `node-redis`, failing closed (`503 SERVICE_UNAVAILABLE`) in production (`RATE_LIMIT_FAIL_MODE=closed`) across auth IP/email/user buckets, room create/join limits, poll create/mutate limits, vote/results limits, chat read/send/mutate limits, and Socket.IO handshake IP, per-user, and per-socket limits.

---

## 9. Room Management Implementation

Room management spans [backend/src/modules/rooms/](../backend/src/modules/rooms/) (`RoomModel` & `RoomMemberModel`) and [frontend/src/features/rooms/](../frontend/src/features/rooms/).

- **Membership & Access Control:** Two fixed roles exist: `owner` and `member`. Room creation, listing (`My Rooms`), join, detail, and leave endpoints require authenticated, active, verified users; room detail, poll, vote, and chat operations verify membership via `RoomMembershipReader` on the backend.
- **CSPRNG Code Generation:** [roomCode.service.ts](../backend/src/modules/rooms/services/roomCode.service.ts) uses Node `crypto.randomInt` over unambiguous uppercase alphanumeric characters (`VX-XXXXXX`), backed by a MongoDB unique `code` index and up to `MAX_ROOM_CODE_GENERATION_ATTEMPTS` (`5`) retries on duplicate-key collisions before returning `503 ROOM_CODE_GENERATION_FAILED`.
- **Transactional Creation & Concurrent Leave Safety ([ADR 0013](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md)):**
  - `createRoomWithOwner` writes both `rooms` (`memberCount: 1`) and `room_members` (`owner`) inside `runInMongoTransaction`.
  - `joinRoomByCode` normalizes input (`VX-...`), enforces uniqueness via compound unique index `(roomId, userId)` + `memberCount` increment inside a transaction, and handles duplicate-key `11000` races idempotently (`200 OK`, `alreadyMember: true` vs `201 Created`).
  - `leaveRoom` runs inside `runInMongoTransaction`: non-owners decrement `memberCount` and delete their membership; owners with other members remaining (`memberCount > 1`) are blocked (`409 ROOM_OWNER_CANNOT_LEAVE`); sole remaining owners (`memberCount === 1`) use a guarded `findOneAndDelete({ _id, ownerId, memberCount: 1 })` to delete the room and owner membership atomically without write-skew races against concurrent joins (`deletedRoom: true`).
  - After leaving, `onMemberLeftRoom` runs `evictUserFromRoomSockets` to remove all of the departing user's sockets from `room:{roomId}`, update Redis presence/typing state, and emit `room:error` (`ROOM_ACCESS_DENIED`).
- **Database Indexes:** `rooms`: unique `{ code: 1 }`, `{ ownerId: 1 }`; `room_members`: unique `{ roomId: 1, userId: 1 }`, compound `{ userId: 1, joinedAt: -1 }` supporting `$match -> $sort -> $lookup` My Rooms queries.

---

## 10. Poll Management Implementation

Poll management spans [backend/src/modules/polls/](../backend/src/modules/polls/) (`PollModel`) and [frontend/src/features/polls/](../frontend/src/features/polls/).

- **Schema & Option Identity:** Each poll belongs to a `roomId` and `createdBy` user, storing `question` (`1`–`200` chars), `2`–`10` embedded `options` subdocuments (`_id` ObjectId + trimmed `1`–`100` char `text`), `status` (`'draft' | 'active' | 'closed'`), monotonic `eventSequence` (default `0`), and `publishedAt` / `closedAt` timestamps. Using stable option ObjectIds rather than array indices protects downstream vote attribution.
- **Lifecycle & Permissions:**
  - Room owners (`role === 'owner'`) can `POST /polls` (creates `draft`, `eventSequence: 0`), `PATCH /polls/:pollId` (draft only), `POST /polls/:pollId/publish` (`draft -> active`, increments `eventSequence` to `1`, triggers `VoteService.handlePollPublished`), and `POST /polls/:pollId/close` (`active -> closed`, increments `eventSequence`, triggers `VoteService.handlePollClosed`).
  - All room members can list polls (`GET /polls`, optional `status` filter, `limit` `1`–`50`, default `20`) and view poll details (`GET /polls/:pollId`).
- **Concurrency & Edit Preservation:** Publishing, closing, and editing execute conditional MongoDB updates filtering on both `pollId`, `roomId`, and current `status` (preventing double publication, post-close edits, or editing active polls—returning `409 POLL_INVALID_TRANSITION` / `409 POLL_NOT_EDITABLE`). Draft edits preserve existing option ObjectIds when retained by matching `optionId`, generate fresh ObjectIds for newly added options, and reject duplicate option texts (case-insensitive) and duplicate option IDs.
- **Cursor Pagination & Indexes:** Keyset pagination encodes `{ createdAtMs, id }` into Base64URL cursors backed by `{ roomId: 1, createdAt: -1, _id: -1 }` and `{ roomId: 1, status: 1, createdAt: -1, _id: -1 }`.

---

## 11. Voting System Implementation

Single-choice voting (`backend/src/modules/votes/`, `frontend/src/features/polls/`) implements **Option A** of [ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md), designed specifically for verifiable durability under Upstash Redis's `64 MB` / `noeviction` limits and disabled persistence inspection (`CONFIG GET`/`INFO persistence` unavailable).

### 11.1 MongoDB-First Linearization & Event Sequencing

Every accepted vote is written durably to MongoDB **before** returning `201 Created`:

1. `POST /api/v1/rooms/:roomId/polls/:pollId/votes` authenticates the active/verified user, verifies room membership (`RoomMembershipReader`), and validates `roomId`, `pollId`, and `optionId`.
2. Inside `runInMongoTransaction`, `VoteRepository` executes a conditional update on `Poll`: match `{ _id: pollId, roomId, status: 'active', 'options._id': optionId }` and atomically execute `$inc: { eventSequence: 1 }`. Concurrent poll closure causes this conditional query to fail matching, diagnosing `409 POLL_CLOSED` / `409 POLL_NOT_ACTIVE` cleanly without accepting post-closure votes.
3. Within the same transaction, `VoteModel` (`{ pollId, roomId, userId, optionId, eventSequence }`) is inserted. Its unique index `{ pollId: 1, userId: 1 }` rejects duplicate votes (`409 VOTE_ALREADY_CAST`) and aborts the transaction so no orphaned `eventSequence` gap is ever committed.
4. `eventSequence` progression contract:
   - Draft creation: `0`
   - Draft edit: unchanged
   - Publish (`draft -> active`): incremented to `1`
   - Each accepted vote: `+1` (`Vote.eventSequence` stores the exact sequence assigned by the conditional poll update)
   - Close (`active -> closed`): `+1`

### 11.2 Bounded Redis Projection & Contiguous Watermark Lua Scripts

Redis stores **zero per-voter user ID sets**, keeping memory strictly `O(1)` per poll (`10` max options) inside a single Hash key `voxora:poll:{pollId}:results` (`{pollId}` hash-tag) containing `watermark`, `status`, `total`, and `opt:<optionId>` fields (`604,800s` / 7-day TTL when active; `86,400s` / 24-hour TTL when closed).

Three atomic Lua scripts in [redisVoteResults.store.ts](../backend/src/modules/votes/stores/redisVoteResults.store.ts) enforce contiguous exact-once aggregation:

- **`APPLY_VOTE_IF_CONTIGUOUS_LUA` / `APPLY_CLOSE_IF_CONTIGUOUS_LUA`:**
  - Key missing -> returns `NEEDS_REBUILD` (never assumes zero counts for an uncached key).
  - `incomingSeq <= watermark` -> returns `ALREADY_APPLIED` (idempotent no-op).
  - `incomingSeq === watermark + 1` -> atomically increments `opt:<optionId>` and `total` (or sets `status = 'closed'`), updates `watermark = incomingSeq`, refreshes TTL, and returns `APPLIED`.
  - `incomingSeq > watermark + 1` -> returns `GAP_DETECTED` **without** modifying counts or watermark, triggering snapshot rebuild + best-effort BullMQ reconciliation enqueue.
- **`SET_REBUILT_RESULTS_LUA`:** Installs a full MongoDB snapshot only if `KEYS[1]` is absent or `existingWatermark < rebuiltWatermark` (otherwise returns `KEPT_NEWER`), guaranteeing slow rebuilds can never clobber newer contiguous updates.

### 11.3 Single-Flight Snapshot Rebuild, HTTP Fallback & Visibility Enforcement

- **Authoritative Snapshot Fallback:** `buildAuthoritativeSnapshotFromMongo` coalesces concurrent rebuilds via `VoteService.inFlightRebuilds` and executes a single MongoDB snapshot transaction reading `Poll` (`eventSequence`, `status`, `options`) and aggregating `Vote` rows (`eventSequence <= poll.eventSequence`) via covered index `{ pollId: 1, eventSequence: 1, optionId: 1 }`. If Redis is unavailable, errors, or lags behind the committed `eventSequence`, `castVote` and `getPollResults` serve the authoritative MongoDB snapshot directly so accepted votes are never missing from HTTP responses.
- **BullMQ Background Recovery ([voteReconciliation.job.ts](../backend/src/modules/votes/jobs/voteReconciliation.job.ts)):** `GAP_DETECTED` or post-commit Redis failures enqueue idempotent jobs (`queue: vote-reconciliation`, `jobId: reconcile-${pollId}-${eventSequence}`, `attempts: 5`, `500ms` exponential backoff) handled by `VoteService.reconcilePollResults`.
- **Backend Result Visibility Policy ([votes.dtos.ts](../backend/src/modules/votes/votes.dtos.ts) & [socketServer.ts](../backend/src/infrastructure/socket/socketServer.ts)):**
  - `draft` polls: `canViewResults = false`, `resultVersion`, `totalVotes`, option `votes`, and `percentage` all returned as `null`.
  - `active` polls: `canViewResults = true` only for room owners (`role === 'owner' || userId === ownerId`) and users who have voted (`hasVoted`); non-owner non-voters receive `null` tallies over HTTP and are **excluded** when `createSocketPollRealtimePublisher` iterates room sockets (`io.in(roomChannel).fetchSockets()`) via `voteRepository.findUserVotedSetInPoll` before emitting `poll:results:updated`.
  - `closed` polls: final tallies become visible to all authorized room members over both HTTP and Socket.IO.

```mermaid
sequenceDiagram
    autonumber
    actor Voter as Room Member
    participant API as Express VoteController / VoteService
    participant Mongo as MongoDB Atlas (ACID TX)
    participant Redis as Redis (APPLY_VOTE_IF_CONTIGUOUS_LUA)
    participant BullMQ as BullMQ (vote-reconciliation)
    participant Sock as Socket.IO Server (poll:results:updated)

    Voter->>API: POST /api/v1/rooms/:roomId/polls/:pollId/votes { optionId }
    API->>API: Auth + Membership Check + Zod Validation
    API->>Mongo: Begin Transaction
    API->>Mongo: Poll.findOneAndUpdate({_id, roomId, status:'active', 'options._id': optionId}, {$inc:{eventSequence:1}})
    alt Poll Closed / Missing / Invalid Option
        Mongo-->>API: Null match -> Abort TX
        API-->>Voter: 409 POLL_CLOSED or 404/400
    else Active Poll Sequence = S
        API->>Mongo: Vote.insertOne({pollId, roomId, userId, optionId, eventSequence: S})
        alt Duplicate Vote (E11000 on {pollId, userId})
            Mongo-->>API: Abort TX (S rolled back)
            API-->>Voter: 409 VOTE_ALREADY_CAST
        else Commit Succeeded (Linearization Point)
            Mongo-->>API: Committed (Vote + eventSequence S)
            API->>Redis: EVAL APPLY_VOTE_IF_CONTIGUOUS_LUA (key, seq=S, optionId, ttl)
            alt APPLIED (S == watermark + 1)
                Redis-->>API: Updated snapshot (watermark = S)
            else GAP_DETECTED / NEEDS_REBUILD / Redis Error
                API->>Mongo: Coalesced Snapshot Rebuild TX (votes where eventSequence <= poll.eventSequence)
                API-->>Redis: SET_REBUILT_RESULTS_LUA (KEPT_NEWER safe)
                API--)BullMQ: Enqueue best-effort job (reconcile-pollId-S)
            end
            API->>Sock: Emit poll:results:updated ONLY to room owner + voted user sockets (or all on closed)
            API-->>Voter: 201 Created { vote, results (visible immediately to voter) }
        end
    end
```

---

## 12. Real-Time Chat Implementation

Room chat spans [backend/src/modules/chat/](../backend/src/modules/chat/), [socketServer.ts](../backend/src/infrastructure/socket/socketServer.ts), and [frontend/src/features/chat/](../frontend/src/features/chat/).

### 12.1 Dual Transport with Unified Service Idempotency

Both REST endpoints (`/api/v1/rooms/:roomId/messages`) and Socket.IO acknowledgements (`chat:message:send`, `chat:message:edit`, `chat:message:delete`) call the same `ChatService`:

- **Idempotent Message Send:** Every message payload supplies a client-generated `clientMessageId` (`8`–`128` chars matching `^[a-zA-Z0-9:_-]{8,128}$`). `MongooseChatRepository.createMessageIdempotently` writes to `messages` with a unique compound index `{ roomId: 1, senderId: 1, clientMessageId: 1 }`. Retries hitting `11000` return the existing persisted message (`isDuplicate: true`, HTTP `200 OK` vs `201 Created` on first write) without re-broadcasting `chat:message:new`.
- **Cursor History & Indexes:** `GET /api/v1/rooms/:roomId/messages` returns `1`–`50` messages (default `30`) sorted `{ createdAt: -1, _id: -1 }` via Base64URL cursor (`{ c, i }`), ensuring stable pagination under concurrent inserts.
- **Edit & Soft-Delete Rules:** Only `senderId === user.userId` may edit or delete (`403 FORBIDDEN` otherwise). Soft deletion sets `deletedAt`, preserves the stable document `_id`, blocks subsequent edits (`409 CHAT_MESSAGE_DELETED`), handles repeated deletes idempotently, redacts `content` in DTO responses (`deletedAt !== null` -> `content: ''`), and broadcasts `chat:message:deleted` without original text.

### 12.2 Ephemeral Presence & Typing Indicators (Redis Lua)

Unlike durable MongoDB messages, presence and typing live strictly in Redis with bounded TTLs (`InMemoryChatEphemeralStateStore` mirrors semantics in non-Redis tests):

- **Multi-Tab Presence (`voxora:room:{roomId}:presence:sockets`, Hash, `3600s` TTL):** Maps `socketId -> { userId, displayName }`. Joining registers each tab's socket ID while deduplicating `users` by `userId` and reporting `onlineCount`; leaving/disconnecting removes only that tab's `socketId`, keeping the user online while another tab remains joined.
- **Throttled Auto-Expiring Typing (`voxora:room:{roomId}:typing:{exp,users}`, ZSET + Hash, `5000ms` expiry, `1500ms` server throttle, `10000ms` safety TTL):** `MARK_TYPING_START_LUA` purges expired entries atomically, throttles repeated broadcasts within `1500ms`, and records expiry deadlines; `ChatPresenceTypingService` pairs Redis state with local expiry timers and clears typing across `chat:typing:stop`, message send (`clearUserTypingInRoom`), `room:leave`, socket `disconnect`, and room eviction. `emitChatTypingUpdate` filters out the recipient's own `userId` per socket.

```mermaid
sequenceDiagram
    autonumber
    actor Sender as Member Tab A
    participant SockSrv as Socket.IO Server / ChatService
    participant Mongo as MongoDB Atlas (messages)
    participant Ephem as Redis Chat Ephemeral Store
    actor Peer as Member Tab B

    Sender->>SockSrv: emit chat:typing:start { roomId }
    SockSrv->>Ephem: MARK_TYPING_START_LUA (1500ms throttle, 5000ms exp)
    Ephem-->>SockSrv: shouldBroadcast=1, typingUsers
    SockSrv-->>Peer: emit chat:typing:update (excludes Sender)

    Sender->>SockSrv: emit chat:message:send { roomId, content, clientMessageId } + ack
    SockSrv->>SockSrv: Rate Limit (IP/User/Socket) + Zod + Room Membership Check
    SockSrv->>Mongo: Insert { roomId, senderId, content, clientMessageId } (unique index)
    alt New Message Created
        Mongo-->>SockSrv: Persisted ChatMessageEntity
        SockSrv->>Ephem: Clear sender typing entries & emit chat:typing:update if changed
        SockSrv-->>Peer: io.to(room:roomId).emit chat:message:new
        SockSrv-->>Sender: io.to(room:roomId).emit chat:message:new + ack { ok: true, data }
    else Duplicate Retry (clientMessageId match)
        Mongo-->>SockSrv: Existing ChatMessageEntity
        SockSrv-->>Sender: ack { ok: true, data } (no duplicate chat:message:new broadcast)
    end
```

---

## 13. Database and Data Management

Voxora persists durable state across **7 Mongoose collections** in MongoDB Atlas (`strictQuery: true`, `serverSelectionTimeoutMS: 5000`, `socketTimeoutMS: 45000`, `maxPoolSize: 10`). _(Note: `email_otps` was removed per [ADR 0011](./ADR/0011-redis-temporary-email-otp-storage.md); `notification_preferences` and `audit_logs` are not implemented.)_

| Collection (Model)                         | Purpose & Key Fields                                                                                                                                                       | Indexes                                                                                                                                        | Lifecycle / Query Notes                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `users` (`UserModel`)                      | User identity, `normalizedEmail`, `passwordHash` (`select: false`), `emailVerified`, `status` (`pending_verification`\|`active`\|`suspended`), `authVersion` (`0` default) | Unique `{ normalizedEmail: 1 }`                                                                                                                | Legacy docs missing `authVersion` default to `0`; atomic `$set passwordHash` + `$inc authVersion` on password reset                |
| `refresh_sessions` (`RefreshSessionModel`) | Hashed opaque refresh sessions (`userId`, `familyId`, `tokenHash`, `authVersion`, `expiresAt`, `revokedAt`, `replacedBySessionId`)                                         | `{ userId: 1 }`, `{ familyId: 1 }`, Unique `{ tokenHash: 1 }`, `{ userId: 1, revokedAt: 1 }`, TTL `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) | Single-use rotation updates `revokedAt` + `replacedBySessionId` conditionally (`revokedAt: null`); reuse revokes entire `familyId` |
| `rooms` (`RoomModel`)                      | Persistent spaces (`name`, optional `description`, uppercase `code`, `ownerId`, `memberCount`)                                                                             | Unique `{ code: 1 }`, `{ ownerId: 1 }`                                                                                                         | Transactional `memberCount` guards sole-owner deletion vs concurrent join                                                          |
| `room_members` (`RoomMemberModel`)         | Membership junction (`roomId`, `userId`, `role: 'owner' \| 'member'`, `joinedAt`)                                                                                          | Unique `{ roomId: 1, userId: 1 }`, `{ userId: 1, joinedAt: -1 }`                                                                               | Compound `(userId, joinedAt)` supports `$match -> $sort -> $lookup` My Rooms aggregation                                           |
| `polls` (`PollModel`)                      | Polls (`roomId`, `createdBy`, `question`, embedded `options: [{ _id, text }]`, `status`, `eventSequence`, `publishedAt`, `closedAt`)                                       | `{ roomId: 1, createdAt: -1, _id: -1 }`, `{ roomId: 1, status: 1, createdAt: -1, _id: -1 }`                                                    | Conditional updates enforce `draft -> active -> closed` & advance `eventSequence`                                                  |
| `votes` (`VoteModel`)                      | Durable vote records (`pollId`, `roomId`, `userId`, `optionId`, `eventSequence`, `createdAt`)                                                                              | Unique `{ pollId: 1, userId: 1 }`, Covered `{ pollId: 1, eventSequence: 1, optionId: 1 }`                                                      | Inserted only inside MongoDB Vote TX; covered index supports fast snapshot rebuilds                                                |
| `messages` (`ChatMessageModel`)            | Durable chat (`roomId`, `senderId`, `content`, `clientMessageId`, `editedAt`, `deletedAt`, timestamps)                                                                     | `{ roomId: 1, createdAt: -1, _id: -1 }`, Unique `{ roomId: 1, senderId: 1, clientMessageId: 1 }`                                               | Soft-delete sets `deletedAt`; DTO layer masks deleted `content` as `""`                                                            |

---

## 14. Redis and Background Processing

Voxora standardizes on `node-redis` (`redisClient.ts`: 5s `connectTimeout`, capped linear reconnect up to 3s for 10 retries) and BullMQ (`bullmq.ts` using `RedisConnection.clientFactory` + `createNodeRedisClient`). Single-key / `{hash-tag}` key conventions prevent multi-slot Redis Cluster `CROSSSLOT` errors across every Lua script.

| Feature Domain                    | Redis Key Pattern                                                                            | Data Structure & TTL                                                                               | Consistency / Failure Semantics                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Registration OTP & Cooldown**   | `voxora:auth:otp:<userId>`<br/>`voxora:auth:otp:meta:<userId>`                               | Hashes (`otpHash`, `attempts`, `maxAttempts`, `challengeId`; resend `metaNonce`), `600s` `PEXPIRE` | Atomic Lua verify/consume + lockout `DEL`; fail-closed `503` when Redis is configured |
| **Password-Reset OTP & Cooldown** | `voxora:auth:otp:password_reset:<userId>`<br/>`voxora:auth:otp:meta:password_reset:<userId>` | Purpose-isolated Hashes (`600s` TTL)                                                               | Shares Lua scripts without colliding with registration challenges                     |
| **Password-Reset Grant**          | `voxora:auth:password-reset:grant:<userId>`                                                  | Hash (SHA-256 `tokenHash`, `expiresAtMs`), `300s` TTL                                              | Atomic `CONSUME_GRANT_LUA` (`DEL` on match); fails closed `503`                       |
| **JWT Revocation**                | `auth:revoked:jti:<jti>`<br/>`auth:revoked:user:<userId>`                                    | String / epoch-ms cutoff, TTL = `JWT_ACCESS_TTL_SECONDS` (`900s`)                                  | Checked on every HTTP/Socket JWT verification; fails closed `503` on Redis error      |
| **Rate Limiting**                 | `rl:<scope>:<identifier>`                                                                    | Fixed-window Lua counter, TTL = window seconds                                                     | `RATE_LIMIT_FAIL_MODE=closed` (`503`) mandatory in production                         |
| **Live Poll Results Projection**  | `voxora:poll:{pollId}:results`                                                               | Hash (`watermark`, `status`, `total`, `opt:<optionId>`), `604,800s` active / `86,400s` closed      | Recoverable projection; falls back to MongoDB snapshot TX on miss/lag                 |
| **Chat Room Presence**            | `voxora:room:{roomId}:presence:sockets`                                                      | Hash (`socketId -> user JSON`), `3600s` TTL                                                        | Multi-tab deduplicated presence; cleared on leave/disconnect/eviction                 |
| **Chat Typing State**             | `voxora:room:{roomId}:typing:exp`<br/>`voxora:room:{roomId}:typing:users`                    | ZSET (expiry ms) + Hash (`userId`, `displayName`, `lastBroadcastAtMs`), `10s` safety TTL           | Atomic ZSET sweep + `1500ms` server throttle + `5000ms` expiration                    |
| **BullMQ Queue & Worker**         | BullMQ internal prefixes (`vote-reconciliation`)                                             | Queue + `Worker` (`concurrency: 2`, `attempts: 5`, `500ms` exponential backoff)                    | Best-effort asynchronous `reconcile-poll-results` recovery on Redis gap/miss          |

---

## 15. User Interface and Experience

- **Visual System ([tokens.css](../frontend/src/styles/tokens.css), [index.css](../frontend/src/styles/index.css)):** Styled exclusively with Tailwind CSS v4 tokens (`--voxora-primary: #5b5ce2`, `--voxora-secondary: #16a6a1`, `--voxora-background: #f7f8fc`, `--voxora-surface: #ffffff`, `--voxora-text: #171923`, `--voxora-danger: #d64545`), `Inter` sans typography, rounded `0.5rem` controls / `0.75rem` cards, and consistent `:focus-visible` outlines.
- **Accessible Primitives & Forms:** Interactive dialogs (`CreateRoomDialog`, `JoinRoomDialog`, `CreatePollDialog`, `EditPollDialog`, `ConfirmDialog`, `ArchitectureDialog`) wrap `radix-ui` primitives for keyboard Escape handling, focus trapping, and ARIA labeling; custom `OtpCodeInput` and `RoomCodeInput` improve multi-character code entry and pasting.
- **Core Pages & Room Workspace:**
  - Auth flows (`/register`, `/verify-email`, `/login`, `/forgot-password`) present inline Zod field messages, masked target emails, countdown timers for resend eligibility, and single-step password confirmation.
  - `/dashboard` summarizes verified user identity (read-only), live Socket.IO status badge, quick links to **My Rooms** and **Join with code**, and single-session / global sign-out buttons.
  - `/rooms` displays owned/joined room cards with copy-code and copy-join-link actions, creation/join modal triggers, loading skeletons, and retry alerts.
  - `/rooms/:roomId` pairs the **Room Polls** section (status tabs `All | Active | Draft | Closed`, owner create/edit/publish/close modals, radio single-choice `PollVotingPanel`, `PollResults` progress bars respecting visibility policy) alongside the **Room Chat** panel (`ChatPresenceIndicator`, reversed/chronological message feed with **Load older messages** pagination, inline edit/delete controls for own messages, `ChatTypingIndicator` with `aria-live="polite"`, unread scroll jump button, and retryable failed-message bubble).
- **Known UI Text Note:** `LandingPage.tsx`, `StatusPage.tsx`, and `DashboardPage.tsx` still contain a few early-milestone strings (e.g., referencing planned pillars or "will appear here next") even though Rooms, Polls, Voting, and Chat are implemented and linked.

---

## 16. Testing and Verification

### 16.1 Repository Test Architecture

- **Backend (`backend/tests/`):**
  - `unit/` (`23` files): Validators, Mongoose model validations, `AppError`/`errorHandler`, `env.ts` checks, `PasswordService`, `OtpService`, `RedisOtpStore`/`PasswordResetGrantStore`/`TokenRevocationStore` (unit edge mocks), `TokenService`/CSRF, `RateLimiter`, `EmailProvider`, `RoomService`, `PollService`, `VoteService`, `ChatService`/`ChatPresenceTypingService`, `HealthService`, and `server.ts` lifecycle tests.
  - `integration/` (`15` files): Supertest HTTP suites (`app`, `health`, `validation`, `auth`, `rooms`, `polls`, `votes`, `chat`), `socket.io-client` suites (`socket`, `voteSocket`, `chatSocket`), and **real Redis Lua integration suites** (`authRedisFlow`, `redisOtpStore`, `redisVoteResults`, `redisChatState`). Notice HTTP/Socket integration suites use `InMemory*` repositories and `MockEmailProvider` so they run without external MongoDB Atlas or Brevo traffic.
- **Frontend (`frontend/tests/`):**
  - `unit/` (`8` files): Vitest + React Testing Library + `@testing-library/user-event` + MSW (`msw/node`) testing routing/scaffolding (`App.test.tsx`), `authForms`, `authSessionAndGuards`, `forgotPassword`, `rooms`, `polls`, `voting`, and `chat`.
  - `e2e/` (`6` files): Playwright Chromium tests running against `vite preview` and `backend/tests/e2e/testAuthServer.ts` (`smoke`, `auth`, `rooms`, `polls`, `voting`, `chat`).

### 16.2 Verification Checks Executed During This Documentation Task

| Category                                    | Tools / Harness                                                                                                                                                                 | Scope                                                                             | Observed Result During This Task                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend Static Checks**                   | `tsc --noEmit`, `eslint .`, `prettier --check .`                                                                                                                                | All `backend/src` & `backend/tests`                                               | **Passed** (`0` type errors, `0` lint warnings/errors, Prettier compliant)                                                                                                                                                                                                                                       |
| **Backend Unit & Integration Suite**        | Vitest `5.1.2` + Supertest + `socket.io-client` + Local Redis (`redis://127.0.0.1:6379`) + `InMemory*` repos                                                                    | `38` test files (`unit` + HTTP/Socket `integration` + real Redis Lua integration) | **Passed:** `38 test files passed (38)`, `137 tests passed (137)` in `6.03s` _(non-fatal Mongoose `validateSync()` deprecation notice printed in model unit tests)_                                                                                                                                              |
| **Backend Production Build**                | `tsc -p tsconfig.build.json`                                                                                                                                                    | Backend compilation to `backend/dist/`                                            | **Passed**                                                                                                                                                                                                                                                                                                       |
| **Frontend Static Checks**                  | `tsc --noEmit`, `eslint .`, `prettier --check .`                                                                                                                                | All `frontend/src` & `frontend/tests`                                             | **Passed** (`0` type errors, `0` lint errors, Prettier compliant)                                                                                                                                                                                                                                                |
| **Frontend Unit & Component Suite**         | Vitest `5.1.2` + RTL + `jsdom` + MSW `3.0`                                                                                                                                      | `8` test files across routing, auth, forgot-password, rooms, polls, voting, chat  | **Passed on clean run:** `8 test files passed (8)`, `22 tests passed (22)` in `8.00s` _(note: an earlier run under worker contention timed out once at `5038ms` vs Vitest's default `5000ms` timeout in `polls.test.tsx`; MSW prints non-fatal unhandled WebSocket upgrade notices in stderr during unit tests)_ |
| **Frontend Production Build**               | `tsc --noEmit && vite build`                                                                                                                                                    | Client SPA bundle & lazy route chunks (`frontend/dist/`)                          | **Passed** in `0.93s` _(emits Vite notice that main `index-*.js` chunk is ~`617.7 kB`, exceeding 500 kB warning threshold)_                                                                                                                                                                                      |
| **Frontend E2E Browser Suite**              | Playwright `1.66.1` (Chromium) + `vite preview` (`4173`) + `testAuthServer.ts` (`E2E_BACKEND_PORT=4010` compiled into temporary test build, then restored default `4000` build) | `8` E2E specs (`smoke`, `auth`, `rooms`, `polls`, `voting`, `chat`)               | **Passed on clean re-run:** `8 passed (8)` in `53.8s` _(note: first full run saw a 5s hydration/form timing failure in `auth.spec.ts:141` `Enter reset code` showing `Email is required`; passed solo in `4.0s` and in full suite in `4.3s` on re-run)_                                                          |
| **Live MongoDB Atlas Runtime Verification** | Mongoose transactions against Atlas (`rooms`, `votes`, `polls`, `chat`, `auth`)                                                                                                 | Multi-doc ACID transactions & index behavior on managed Atlas                     | **Not re-executed in this documentation task** _(feature implementation reports record earlier manual/scripted Atlas runs, not verified live during this pass)_                                                                                                                                                  |
| **Live Brevo HTTPS API Delivery**           | `BrevoHttpEmailProvider` (`POST https://api.brevo.com/v3/smtp/email`)                                                                                                            | Real email delivery outside `MockEmailProvider` / mocked `fetch`                  | **Not executed** _(intentionally avoided external email dispatch during automated verification)_                                                                                                                                                                                                                 |
| **Load / Stress Testing**                   | `k6`                                                                                                                                                                            | Concurrent connection & vote throughput benchmarking                              | **Not executed / Not implemented** _(planned in `PROJECT_SPECIFICATION.md`, no `k6` scripts present)_                                                                                                                                                                                                            |

---

## 17. Challenges Faced and Technical Solutions

1. **Vote Durability Under Upstash `64 MB` / `noeviction` Constraints ([ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md))**
   - _Problem:_ `PROJECT_SPECIFICATION.md` originally suggested Redis-buffered vote acceptance flushed later by BullMQ. Live Upstash inspection revealed a `64 MB` limit, `noeviction`, and disabled `CONFIG GET`/`INFO persistence` (preventing verification of synchronous disk persistence), creating silent vote-loss risk if Redis dropped buffered votes before worker flush.
   - _Solution:_ Switched to synchronous MongoDB ACID transactions (`Poll.eventSequence` `$inc` + `Vote` unique insert) prior to HTTP `201`, keeping Redis strictly as a bounded recoverable projection (`O(1)` hash, no per-voter Redis sets) updated by contiguous-watermark Lua scripts with single-flight MongoDB snapshot fallback and BullMQ `vote-reconciliation` recovery.
   - _Trade-off:_ Higher vote write RTT (one MongoDB transaction) in exchange for strict zero-loss durability and bounded Redis memory.

2. **Cross-Origin Refresh Cookies and CSRF Across Future Vercel / Render Domains ([ADR 0008](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md))**
   - _Problem:_ Frontend (`*.vercel.app`) and backend (`*.onrender.com`) default to different registrable domains, preventing client JavaScript from reading `Set-Cookie` CSRF cookies via `document.cookie` while browser refreshes wipe in-memory tokens.
   - _Solution:_ `GET /api/v1/auth/csrf` issues a random `csrfToken` paired with an HMAC-signed `HttpOnly` `voxora_csrf` cookie over allowlisted CORS responses; cookie-mutating endpoints enforce both `Origin`/`Referer` allowlisting and constant-time header-vs-cookie matching; `COOKIE_SAME_SITE` and `COOKIE_DOMAIN` allow upgrading to first-party `SameSite=Lax` when custom subdomains are configured.
   - _Limitation:_ Cross-site third-party cookie blocking (e.g., Safari ITP) can still block `SameSite=None` cookies until custom same-site subdomains are used.

3. **Concurrent Password Reset, Login & Refresh Token Races ([ADR 0012](./ADR/0012-password-reset-otp-and-grant-strategy.md))**
   - _Problem:_ A slow Argon2id login verification or an overlapping `/auth/refresh` execution racing with password reset could mint replacement sessions/JWTs after cleanup already ran.
   - _Solution:_ Password reset validates/consumes the Redis grant _before_ Argon2id hashing and atomically increments `authVersion` alongside updating `passwordHash`; login binds tokens to the exact user snapshot whose password verified; refresh checks authoritative `authVersion` before and after rotation while preserving the session's original `authVersion`; central `TokenService.verifyAccessToken` verifies `authVersion` authoritatively on both HTTP and Socket.IO.
   - _Trade-off:_ Access token verification incurs an authoritative MongoDB `authVersion` lookup on every authenticated request/handshake.

4. **Sole-Owner Room Deletion vs Concurrent Join Write Skew ([ADR 0013](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md))**
   - _Problem:_ Without row-level serialization on the `Room` document, snapshot-isolated transactions could let a sole owner delete a room while another user concurrently inserts a `room_members` row.
   - _Solution:_ Store `memberCount` directly on `Room`, increment it inside `joinRoomByCode` transactions, and execute `findOneAndDelete({ _id, ownerId, memberCount: 1 })` when the owner attempts to leave empty rooms, forcing write conflict detection and safe serialization.

5. **Out-of-Order Redis Cache Updates & Rebuilds ([ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md))**
   - _Problem:_ Concurrent vote bursts or slow snapshot rebuilds could overwrite newer Redis tallies or double-count votes if gaps occur.
   - _Solution:_ Contiguous watermark enforcement (`APPLY_VOTE_IF_CONTIGUOUS_LUA` applies only when `seq === watermark + 1`, refuses gaps, treats `<= watermark` as no-op) plus monotonic `SET_REBUILT_RESULTS_LUA` (`KEPT_NEWER` when `existingWatermark >= rebuiltWatermark`) and single-flight rebuild coalescing.

6. **Duplicate Chat Messages Across Timeouts & Multi-Tab Socket Presence**
   - _Problem:_ Flaky networks or dual HTTP fallback after Socket ack timeout (`8000ms`) could persist duplicate messages, while closing one browser tab could wrongly mark a multi-tab user offline.
   - _Solution:_ Required client-generated `clientMessageId` backed by unique index `{ roomId, senderId, clientMessageId }` + optimistic RTK Query deduplication, and keyed Redis presence by `socketId` (`voxora:room:{roomId}:presence:sockets`) rather than `userId` alone.

---

## 18. Limitations and Future Improvements

### 18.1 Current Implementation Limitations

- **Profile Editing & Notification Mute Gaps:** Self-service user profile updates (`displayName`, avatars) and chat notification mute/disable controls (`notification_preferences` model, API, UI toggle) are not implemented.
- **Poll Scope:** Only single-choice polls without reopening, scheduled close timers, or moderator delegation are supported (by design for the initial release).
- **Bundle Size & Test Stability Warnings:** Vite production builds emit a chunk-size warning (`index-*.js` ~`617.7 kB > 500 kB` before gzip), `polls.test.tsx` sits close to Vitest's `5000ms` default timeout under heavy CPU load, `auth.spec.ts:141` demonstrated one fast-navigation form hydration flake before passing cleanly on re-run, and unit model validation triggers a Mongoose `validateSync()` deprecation notice.
- **Authoritative Token Version Lookup Cost:** Every authenticated HTTP request executes an `AuthVersionReader` user lookup rather than reading a short-TTL cache, prioritizing strict fail-closed revocation consistency over read latency.
- **Legacy UI Wording:** Minor early-milestone copy remains on `LandingPage.tsx`, `StatusPage.tsx`, and `DashboardPage.tsx`.
- **Single-Instance Socket.IO Adapter & In-Process Typing Timers:** Socket.IO currently uses the default single-process adapter alongside `ChatPresenceTypingService` in-process expiry timers (`Redis` TTL handles distributed key expiry, while cross-instance Socket.IO fanout would require a Redis Streams/PubSub adapter if horizontally scaled).

### 18.2 Missing Specification & Infrastructure Deliverables

- **OpenAPI / Swagger Specification:** Mentioned in [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md) and tracked as a gap in [API_DOCUMENTATION.md](./API_DOCUMENTATION.md); no `.yaml`/`.json` OpenAPI artifact exists yet.
- **Load Testing (`k6`):** Deferred; no `k6` scripts exist in the repository.
- **Planned CI/CD & Cloud Deployment (Not Yet Configured):**
  1. **GitHub Actions CI/CD:** Automate typecheck, lint, format checks, Vitest, builds, and Playwright E2E gates (`.github/workflows/` currently contains only `.gitkeep`).
  2. **Backend Deployment on Render:** Provision managed production Node service with `TRUST_PROXY=1`, production Atlas & Upstash Redis secrets, and `COOKIE_SAME_SITE` / `CORS_ORIGIN` hardening.
  3. **Frontend Deployment on Vercel:** Provision static Vite build with production `VITE_API_BASE_URL` & `VITE_SOCKET_URL`, ideally under custom first-party subdomains (`COOKIE_DOMAIN`) alongside the backend to avoid cross-site third-party cookie restrictions.
  4. **Production Monitoring & Error Tracking:** Structured alerting/error-tracking integration beyond Pino stdout logs.

---

## 19. Conclusion

Voxora delivers a cohesive, production-structured TypeScript MERN application covering authenticated accounts with mandatory Brevo OTP verification and atomic password reset, persistent `VX-XXXXXX` rooms with ACID membership invariants, owner-controlled poll lifecycles, durable MongoDB-first single-choice voting backed by bounded Redis contiguous-watermark projection and BullMQ recovery, and idempotent real-time room chat with cursor pagination, editing, soft deletion, presence, and typing indicators.

While optional profile editing, chat notification mute preferences, OpenAPI generation, `k6` load testing, CI/CD workflows, and Render/Vercel deployments remain for subsequent engineering milestones, the implemented foundation satisfies the core functional, architectural, security, and verification standards established in [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md) and is ready to enter CI/CD and deployment preparation.

---

**Back to Overview:** [Voxora Root README](../README.md)
