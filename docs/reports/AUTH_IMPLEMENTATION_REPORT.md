# Voxora — Authentication, Email OTP Verification & Session Management Implementation Report

> **Date:** 2026-12-30  
> **Branch:** `feat/authentication-and-session-management`  
> **Status:** Implemented and verified across automated unit, integration, and Playwright E2E suites

---

## 1. Executive Summary

This report documents the end-to-end authentication, email OTP verification, session management, Redis-backed rate limiting, Brevo SMTP transactional email delivery, Socket.IO authentication, validation standards, and React Hot Toast notification system implemented in **Voxora**.

Key outcomes:
- Registration requires mandatory 6-digit email OTP verification via **Nodemailer + Brevo SMTP relay** (`smtp-relay.brevo.com:587`, `STARTTLS`) before any user account becomes active or receives an authenticated session.
- Access tokens are short-lived `HS256` JWTs (`15m`) kept exclusively in frontend Redux memory, while refresh sessions use `256`-bit CSPRNG opaque tokens in `HttpOnly` cookies with atomic rotation, reuse detection, and family revocation.
- Cross-origin CSRF protection combines strict `Origin`/`Referer` allowlisting with an HMAC-signed `HttpOnly` `voxora_csrf` cookie verified in constant time against `X-CSRF-Token`.
- Centralized **Upstash Redis**-backed rate limiting (`node-redis` atomic Lua script) protects HTTP auth routes (IP + normalized email + user buckets, returning `429` with `Retry-After`) and Socket.IO handshakes/events (per-IP handshake, per-user, and per-socket limits), failing closed (`503`) in production on Redis outages.
- Permanent frontend/backend validation standards and global top-center **React Hot Toast** standards were codified in `docs/PROJECT_SPECIFICATION.md` and enforced across all forms and endpoints.

---

## 2. Original Architecture Inspected

Before implementation, inspection confirmed:
- **Backend scaffold:** Express 5 modular monolith (`backend/src/app.ts`, `backend/src/server.ts`), Zod `validateRequest` storing DTOs on `res.locals.validated`, `AppError` hierarchy, standardized `sendSuccess`/`sendError` envelopes, Mongoose (`ADR 0001`), `node-redis` (`ADR 0002`), BullMQ (`ADR 0003`), Pino structured logger with redaction, and an unauthenticated Socket.IO handshake placeholder.
- **Frontend scaffold:** React 19 + Vite 8 + TypeScript SPA with Atomic Design UI primitives, Tailwind CSS (`ADR 0004`), Radix UI (`ADR 0005`), Redux Toolkit + RTK Query `baseApi` (`credentials: 'include'`), and lazy `autoConnect: false` Socket.IO client.
- **Gaps resolved:** No auth endpoints/models/middleware existed; `ADR 0008` awaited final approval; `react-hot-toast` and backend auth/email packages were absent; Pino logger needed OTP/SMTP redaction paths; `docs/PROJECT_SPECIFICATION.md` lacked permanent validation and toast standards.

---

## 3. Architecture Decisions Made

- **[ADR 0008 (Accepted)](../ADR/0008-cross-origin-authentication-and-csrf-strategy.md):**
  - Short-lived (`15m`) JWT in frontend memory sent via `Authorization: Bearer` (HTTP) and `handshake.auth.token` (Socket.IO).
  - Rotating `7d` opaque refresh token in `HttpOnly` `voxora_refresh` cookie (`SameSite=Lax` in dev, `SameSite=None; Secure` in prod by default, overridable via `COOKIE_SAME_SITE` / `COOKIE_DOMAIN`).
  - Cross-origin CSRF protection via `GET /api/v1/auth/csrf` + `HttpOnly` signed `voxora_csrf` cookie + `X-CSRF-Token` header + strict `Origin`/`Referer` allowlisting.
  - Immediate revocation in Redis (`auth:revoked:jti:{jti}` and `auth:revoked:user:{userId}`).
- **[ADR 0010 (Accepted)](../ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md):**
  - `EmailProvider` abstraction with `BrevoSmtpEmailProvider` (Nodemailer STARTTLS on port `587`, sender `Voxora <anti26886@gmail.com>`) and `MockEmailProvider` for tests.
  - Centralized atomic Lua `RedisRateLimiter` over `node-redis`, failing closed (`503 SERVICE_UNAVAILABLE`) in production when Redis is unreachable and restricting `InMemoryRateLimiter` fallback strictly to non-production unconfigured/explicit fallback modes.

---

## 4. Backend Implementation

- **Configuration (`backend/src/config/env.ts`):** Validates `JWT_*`, `REFRESH_TOKEN_*`, `OTP_*`, `CSRF_*`, `COOKIE_*`, `SMTP_*`, `EMAIL_FROM_*`, and `RATE_LIMIT_*` variables at startup. Rejects Gmail SMTP hosts (`gmail.com` / `googlemail.com`) and rejects `RATE_LIMIT_FAIL_MODE=memory_fallback` in production without exposing secret values in `EnvValidationError`.
- **Common & Middleware (`backend/src/common/`, `backend/src/middleware/`):** Expanded `API_ROUTES`, `ERROR_CODES`, `AppError` (`UnauthorizedError`, `ForbiddenError`, `ConflictError`, `TooManyRequestsError`, `ServiceUnavailableError`), `errorHandler` (`Retry-After` header on `429`), email normalization/masking (`normalizeEmail`, `maskEmail`), and Pino redaction (`otp`, `otpHash`, `smtpPass`, `confirmPassword`, `csrfToken`, etc.).
- **Email Infrastructure (`backend/src/infrastructure/email/`):**
  - `email.types.ts`: `EmailProvider` contract and `EmailProviderError`.
  - `otpEmailTemplate.ts`: HTML-escaped responsive Voxora verification template + plain-text body.
  - `brevoSmtpEmailProvider.ts`: Centralized `createBrevoSmtpTransporter` + STARTTLS `sendRegistrationOtpEmail` + `verifyConnection`.
  - `mockEmailProvider.ts`: Test double capturing delivered payloads and supporting failure injection.
- **Rate Limiting (`backend/src/infrastructure/rateLimit/`):**
  - `redisRateLimiter.ts`: Atomic Lua script (`INCR`, `PEXPIRE`, `PTTL`) on `node-redis` + fail-closed `503` handling.
  - `rateLimitMiddleware.ts`: Multi-bucket Express middleware supporting IP, hashed normalized email (`sha256(normalizeEmail(email))`), and user ID keys, emitting `RateLimit-*` and `Retry-After` headers.
  - `socketRateLimiter.ts`: Per-IP handshake, per-user event, and per-socket event rate limits.
- **Auth Module (`backend/src/modules/auth/`):**
  - `auth.validators.ts`: Strict Zod schemas (`displayName` 2–50, `email` normalized lowercase, `password` 8–128 with upper/lower/digit/special, `confirmPassword` match, 6-digit `otp`).
  - `services/`: `PasswordService` (Argon2id + dummy hash timing equalization), `OtpService` (CSPRNG + HMAC-SHA256), `TokenService` (`jose` HS256 JWT with `iatMs` + opaque refresh hashing + signed CSRF pairs), `TokenRevocationStore` (Redis + non-prod memory fallback), and `AuthService`.
  - `middleware/`: `authenticateHttp` (Bearer JWT + revocation check) and `createCsrfProtectionMiddleware`.
  - `controllers/auth.controller.ts` & `routes/auth.routes.ts` & `auth.module.ts`.
- **Socket.IO (`backend/src/infrastructure/socket/socketServer.ts`):** Authenticates every handshake using `Origin` check + IP handshake rate limit + shared `TokenService.verifyAccessToken` (`handshake.auth.token`), sets `socket.data.user`, and enforces per-user & per-socket limits in `socket.use(...)`.

---

## 5. Frontend Implementation

- **Providers & Global Toast (`frontend/src/app/providers/AppProviders.tsx`, `frontend/src/lib/toast.ts`):** Mounts `<AuthBootstrap />` and **one** global `<Toaster position="top-center" />` styled with Voxora CSS design tokens. Uses stable toast IDs (`TOAST_IDS`) to deduplicate notifications.
- **Auth State (`frontend/src/features/auth/authSlice.ts`):** Stores `status` (`initializing` | `authenticated` | `unauthenticated` | `refreshing`), `user`, in-memory `accessToken`, in-memory `csrfToken`, and transient `pendingVerification` metadata (never storing passwords, OTPs, or tokens in `localStorage`/`sessionStorage`).
- **RTK Query & Refresh Mutex (`frontend/src/services/api/baseApi.ts`, `frontend/src/features/auth/authApi.ts`):**
  - Injects `Authorization: Bearer` and `X-CSRF-Token` headers.
  - `WeakMap`-scoped `runRefreshWithMutex` guarantees at most one `GET /auth/csrf` + `POST /auth/refresh` flight across concurrent `401` responses and React 19 `StrictMode` mounts, retrying queued requests once or clearing auth cleanly on failure.
- **Validation & Forms (`frontend/src/features/auth/validation/authSchemas.ts`, `apiError.ts`, `components/`):**
  - `RegisterPage`, `VerifyEmailPage`, `LoginPage`, and protected `DashboardPage` built with React Hook Form + Zod (`zodResolver`, `noValidate`), accessible inline errors (`aria-invalid`, `aria-describedby`, `role="alert"`), `PasswordInput` visibility toggles, OTP paste sanitization, live expiry/resend countdowns, and `OTP_EXPIRED` cooldown recovery.
- **Guards & Socket Lifecycle (`ProtectedRoute.tsx`, `GuestOnlyRoute.tsx`, `useAuthenticatedSocket.ts`):** Waits for `initializing` session restoration before routing, preserves intended location, redirects verified users from guest routes to `/dashboard`, connects Socket.IO only when authenticated with `auth: { token }`, and disconnects on logout.

---

## 6. Database Schema and Indexes

- **`users`:** `email`, unique `normalizedEmail`, `displayName` (2–50), `passwordHash` (`select: false`), `emailVerified`, `emailVerifiedAt`, `status` (`pending_verification` | `active` | `suspended`), timestamps.
- **`email_otps`:** `userId` (indexed), `normalizedEmail`, `purpose` (`registration`), `otpHash` (HMAC-SHA256), `expiresAt` (TTL cleanup index `{ expireAfterSeconds: 0 }`), `attempts`, `maxAttempts`, `resendCount`, `maxResends`, `lastSentAt`, `consumedAt`, partial unique index `{ normalizedEmail: 1, purpose: 1 }` where `consumedAt: null`, and `{ normalizedEmail: 1, purpose: 1, createdAt: -1 }`.
- **`refresh_sessions`:** `userId` (indexed), `familyId` (indexed), unique `tokenHash`, `expiresAt` (TTL cleanup index `{ expireAfterSeconds: 0 }`), `lastUsedAt`, `revokedAt`, `revokedReason`, `replacedBySessionId`, `userAgent`, `ipAddress`, and `{ userId: 1, revokedAt: 1 }`.
- **Redis Keys:** `rl:*` (rate-limit counters with window TTL), `auth:revoked:jti:{jti}`, `auth:revoked:user:{userId}`.

---

## 7. API Endpoint Documentation

| Method | Endpoint | Auth / CSRF / Rate Limit | Purpose & Status Codes |
| --- | --- | --- | --- |
| `GET` | `/api/v1/auth/csrf` | IP rate limit | Issues `voxora_csrf` cookie + `{ csrfToken }` (`200`, `429`) |
| `POST` | `/api/v1/auth/register` | IP + email rate limit | Creates pending user + sends OTP email (`201`, `400`, `409`, `429`, `503`) |
| `POST` | `/api/v1/auth/verify-email` | IP + email rate limit | Verifies OTP atomically, activates user, establishes session (`200`, `400`, `403`, `409`, `429`) |
| `POST` | `/api/v1/auth/resend-verification` | IP + email rate limit | Resends OTP, invalidates prior code (`200`, `400`, `429`, `503`) |
| `POST` | `/api/v1/auth/login` | IP + email rate limit | Authenticates verified user (`200`, `400`, `401`, `403`, `429`) |
| `POST` | `/api/v1/auth/refresh` | CSRF + Origin + IP limit | Rotates refresh token, detects reuse (`200`, `401`, `403`, `429`) |
| `POST` | `/api/v1/auth/logout` | CSRF + Origin + optional Bearer | Idempotent current session & `jti` revocation (`200`, `403`, `429`) |
| `POST` | `/api/v1/auth/logout-all` | Bearer + CSRF + Origin + IP/user limits | Revokes all user sessions & access tokens (`200`, `401`, `403`, `429`) |
| `GET` | `/api/v1/auth/me` | Bearer + IP/user limits | Returns authenticated `UserResponseDto` (`200`, `401`, `429`) |

---

## 8. Email OTP Generation and Delivery Flow

1. `OtpService.generateNumericOtp()` creates a zero-padded 6-digit code via `crypto.randomInt(0, 1_000_000)`.
2. `OtpService.hashOtp(normalizedEmail, 'registration', otp)` computes HMAC-SHA256 using `OTP_HMAC_SECRET`.
3. `EmailOtpRepository.issueChallengeReplacingExisting` stores only `otpHash`, `expiresAt`, `lastSentAt`, and counters.
4. `EmailProvider.sendRegistrationOtpEmail` invokes `BrevoSmtpEmailProvider` (Nodemailer STARTTLS to `smtp-relay.brevo.com:587` from `Voxora <anti26886@gmail.com>`).
5. If delivery fails (`EmailProviderError`), the newly created challenge and brand-new pending user are deleted and `503 EMAIL_DELIVERY_FAILED` is returned—never marking verification successful.

---

## 9. OTP Security, Expiry and Resend Behavior

- **Expiry:** 10 minutes (`600s`), enforced explicitly on verification even before MongoDB TTL cleanup runs.
- **Attempts:** Max 5 wrong attempts per active OTP challenge via atomic `findOneAndUpdate` (`attempts < maxAttempts`). Reaching 5 locks the challenge (`429 OTP_ATTEMPTS_EXCEEDED`).
- **Concurrency:** `consumeActiveChallenge` atomically matches `{ _id, otpHash, consumedAt: null, expiresAt: { $gt: now }, attempts: { $lt: maxAttempts } }` and sets `consumedAt`, allowing at most one concurrent verification to succeed.
- **Resend:** 60s cooldown (`429 OTP_RESEND_COOLDOWN` + `Retry-After`) and max 5 resends (`429 OTP_RESEND_LIMIT_EXCEEDED`). Each resend atomically replaces `otpHash` and resets `attempts = 0`, invalidating prior OTPs.
- **Anti-enumeration:** `/resend-verification` returns generic `200` without sending email for unknown or already-verified addresses; `/login` runs dummy Argon2id verification for unknown emails and returns generic `401 INVALID_CREDENTIALS` unless both email and password match an unverified user (`403 EMAIL_NOT_VERIFIED`).

---

## 10. Complete Registration & Email OTP Flows

```mermaid
sequenceDiagram
  autonumber
  actor U as User (React SPA)
  participant API as Express Auth API
  participant DB as MongoDB (Repos)
  participant Mail as EmailProvider (Brevo SMTP)

  U->>API: POST /auth/register (displayName, email, password, confirmPassword)
  API->>DB: Create/update pending user (emailVerified=false) + HMAC OTP hash
  API->>Mail: sendRegistrationOtpEmail(to, displayName, otp, 10m)
  alt SMTP Delivery Fails
    Mail-->>API: EmailProviderError
    API->>DB: Rollback newly created pending user & OTP challenge
    API-->>U: 503 EMAIL_DELIVERY_FAILED
  else SMTP Dispatched
    Mail-->>API: messageId
    API-->>U: 201 RegisterResponseDto (maskedEmail, cooldown; NO OTP/tokens)
  end

  U->>API: POST /auth/verify-email (email, otp)
  API->>DB: Atomic consumeActiveChallenge + markEmailVerified
  API->>DB: Create refresh_sessions record (familyId)
  API-->>U: 200 AuthSessionResponseDto + Set-Cookie(voxora_refresh, voxora_csrf)
```

---

## 11. Complete Login Flow

1. Frontend validates `email` & `password` via Zod (`loginFormSchema`) and submits `POST /api/v1/auth/login`.
2. Backend checks IP and normalized-email rate limits, validates body with `loginBodySchema`, loads user with `passwordHash`, and verifies Argon2id password (or dummy hash).
3. Unverified accounts with valid credentials receive `403 EMAIL_NOT_VERIFIED` (`{ email, maskedEmail }`), prompting the frontend to redirect cleanly to `/verify-email`.
4. Verified active accounts receive a new `refresh_sessions` record, `HttpOnly` `voxora_refresh` + `voxora_csrf` cookies, and `{ user, accessToken, csrfToken }`.

---

## 12. Access-Token & Refresh-Token Lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant SPA as Frontend (Memory + RTK Query)
  participant API as Express Auth API
  participant DB as MongoDB (refresh_sessions)
  participant Redis as Upstash Redis

  Note over SPA: Page reload clears memory
  SPA->>API: GET /auth/csrf
  API-->>SPA: 200 { csrfToken } + Set-Cookie(voxora_csrf)
  SPA->>API: POST /auth/refresh (X-CSRF-Token + Cookie)
  API->>DB: Atomic rotateSessionAtomically(sessionId)
  alt Token Already Revoked (Reuse)
    DB-->>API: revokedAt != null
    API->>DB: revokeFamily(familyId)
    API-->>SPA: 401 REFRESH_TOKEN_REUSED (clears cookies)
  else Active Session
    API->>DB: Insert successor session (same familyId)
    API-->>SPA: 200 { user, accessToken, csrfToken } + rotated cookies
    SPA->>API: GET /auth/me (Authorization: Bearer accessToken)
    API->>Redis: Check auth:revoked:jti & auth:revoked:user
    API-->>SPA: 200 { user }
  end
```

---

## 13. Browser Session Restoration & Concurrent 401 Handling

- `AuthBootstrap` runs `restoreSession()` once when `auth.status === 'initializing'`.
- `runRefreshWithMutex` shares a `WeakMap`-keyed promise per Redux `dispatch` instance so React 19 `StrictMode` and simultaneous `401` API errors trigger at most **one** `/auth/csrf` + `/auth/refresh` cycle before retrying queued requests.
- Initial silent restoration failure transitions to `'unauthenticated'` without firing an error toast; active-session refresh expiry fires one deduplicated `TOAST_IDS.SESSION_EXPIRED` toast.

---

## 14. Token Rotation, Reuse Detection, Cookie & CSRF Behavior

- Every refresh generates a new 256-bit token, atomically marks the old session `revokedAt = now` (`revokedReason: 'rotated'`) with `replacedBySessionId`, and persists the successor in the same `familyId`.
- Presenting any already-revoked token revokes every non-revoked session in that `familyId` (`reuse_detected`).
- `voxora_refresh` and `voxora_csrf` cookies use `HttpOnly: true`, `Path: '/api/v1/auth'`, `SameSite: 'lax'` (`Secure: false`) in dev/test and `SameSite: 'none'` (`Secure: true`) in production (overridable via `COOKIE_SAME_SITE` / `COOKIE_DOMAIN`).
- Mutating cookie endpoints require matching `Origin`/`Referer` and timing-safe HMAC verification between `X-CSRF-Token` and `voxora_csrf`.

---

## 15. Logout and Logout-All

- `POST /api/v1/auth/logout`: Idempotently revokes the refresh session matching the `voxora_refresh` cookie, records `auth:revoked:jti:{jti}` in Redis until the token's `exp`, and clears both cookies.
- `POST /api/v1/auth/logout-all`: Revokes all active `refresh_sessions` for the authenticated user, writes `auth:revoked:user:{userId}` with `now.getTime()` in Redis + blacklists current `jti`, clears cookies, and resets RTK Query cache.

---

## 16. Socket.IO Authentication Flow

1. Frontend `useAuthenticatedSocket` leaves `socketClient` disconnected (`autoConnect: false`) until `auth.status === 'authenticated'` and `accessToken` is present, setting `socket.auth = { token: accessToken }`.
2. Backend `io.use` verifies `Origin`, consumes `SocketRateLimiter.consumeHandshake(ip)`, extracts `socket.handshake.auth.token`, and runs `TokenService.verifyAccessToken` (including Redis revocation checks).
3. Valid sockets bind `socket.data.user` and `socket.data.requestId`.
4. `socket.use` enforces per-user (`rl:socket:user:{userId}`) and per-socket (`rl:socket:conn:{socketId}`) limits, emitting `system:error` (`RATE_LIMIT_EXCEEDED`) and rejecting events when exceeded.

---

## 17. Toast Notification & Validation Strategy

- **Validation:** Backend and frontend share identical Zod boundaries (`displayName` 2–50, normalized email <= 254, password 8–128 with upper/lower/digit/special, matching `confirmPassword`, 6-digit numeric OTP). Backend uses `validateRequest` + `z.strictObject(...)` and returns `ValidationErrorDetailDto[]` mapped by `mapValidationErrorsToForm` onto React Hook Form fields.
- **Toast Architecture:** Single `<Toaster position="top-center" />` in `AppProviders` styled via CSS tokens. `TOAST_IDS` deduplicates repeated auth/network/session-expiry notifications. Per-field validation errors stay inline (`role="alert"`), and routine silent refreshes/reads show no toast.

---

## 18. Rate-Limiting Configuration & Error/Failure Behavior

| Scope | Default Max / Window | Key Pattern |
| --- | --- | --- |
| Registration | `5 / 15m` (IP), `3 / 15m` (email) | `rl:auth:register:ip:*`, `rl:auth:register:email:*` |
| Verify OTP | `20 / 15m` (IP), `10 / 15m` (email) | `rl:auth:verify-otp:ip:*`, `rl:auth:verify-otp:email:*` |
| Resend OTP | `5 / 15m` (IP), `3 / 15m` (email) | `rl:auth:resend-otp:ip:*`, `rl:auth:resend-otp:email:*` |
| Login | `10 / 15m` (IP), `5 / 15m` (email) | `rl:auth:login:ip:*`, `rl:auth:login:email:*` |
| Refresh | `30 / 15m` (IP) | `rl:auth:refresh:ip:*` |
| CSRF / Logout / Logout-All / Me | `30 / 15m` (IP + user where authed) | `rl:auth:sensitive:ip:*`, `rl:auth:sensitive:user:*` |
| Socket Handshake & Events | `20 / 60s` (IP), `60 / 10s` (user), `30 / 10s` (conn) | `rl:socket:*` |

- **Redis Failure Behavior:** `RedisRateLimiter` and `RedisTokenRevocationStore` fail closed (`503 SERVICE_UNAVAILABLE`) in production (`RATE_LIMIT_FAIL_MODE=closed` enforced by `env.ts`) and whenever Redis is configured with `failMode: 'closed'`. Bounded `InMemoryRateLimiter` / `InMemoryTokenRevocationStore` are restricted to non-production when `REDIS_URL` is unset or `memory_fallback` is explicitly selected in non-prod.

---

## 19. Security Controls Summary

- Argon2id password hashing + dummy timing equalization; zero plaintext passwords, refresh tokens, or OTPs stored or returned.
- Pino logger redacts passwords, `confirmPassword`, `otp`, `otpHash`, `smtpPass`, `accessToken`, `refreshToken`, `csrfToken`, cookies, and `Authorization` headers.
- Strict CORS origin allowlist (`credentials: true`, no `*`), Helmet headers, 100kb JSON cap, `z.strictObject` rejecting mass-assignment fields (`role`, `emailVerified`).
- No credentials persisted in browser `localStorage`, `sessionStorage`, IndexedDB, or URL query strings.

---

## 20. Test Coverage and Observed Results

- **Backend (`cd backend && npm run typecheck && npm run lint && npm run format:check && npm run test && npm run build`):**
  - **18 test files, 63 tests** covering env validation (including Brevo SMTP & Gmail rejection), Zod schemas, Argon2id/OTP HMAC, JWT/revocation/CSRF, Brevo/Mock email provider, Redis/in-memory rate limiters (concurrency, expiry, fail-closed `503`), Mongoose schema/index contracts, `AuthService` concurrency/expiry/lockout/rotation/reuse, full HTTP Supertest auth/OTP/rate-limit/CSRF flows, and `socket.io-client` auth + per-user/per-socket rate limits.
- **Live Infrastructure Handshake Verification:**
  - Verified live connectivity using `backend/.env`: MongoDB Atlas (`status: "up"`), Upstash Redis (`status: "up"`) with atomic Lua `RedisRateLimiter` check (`[true, true, false]`), and Brevo SMTP STARTTLS `verifyConnection()` (`brevoSmtpVerified: true`).
- **Frontend (`cd frontend && npm run typecheck && npm run lint && npm run format:check && npm run test && npm run build`):**
  - **3 test files, 12 tests** (Vitest + RTL + MSW) covering registration/OTP/login validation, paste support, cooldowns, inline vs toast error handling, toast deduplication, silent session restoration, concurrent `401` refresh mutex deduplication, route guards, logout cache clearing, zero browser storage persistence, and authenticated Socket.IO lifecycle.
- **Playwright E2E (`cd frontend && npm run test:e2e`):**
  - **3 tests** in Chromium against `backend/tests/e2e/testAuthServer.ts` + `vite preview`: full registration -> OTP verification -> protected dashboard -> browser reload session restoration -> logout -> protected guard; expired OTP -> resend -> invalid/valid login; and landing/status smoke test.

*(Exact final run commands and counts verified in Step 7 below.)*

---

## 21. Environment Variables & Brevo Setup

See [backend/.env.example](../../backend/.env.example) and [backend/README.md](../../backend/README.md) for all variables (`JWT_*`, `REFRESH_TOKEN_*`, `OTP_*`, `CSRF_*`, `COOKIE_*`, `SMTP_*`, `EMAIL_FROM_*`, `RATE_LIMIT_*`) and Brevo sender-verification/SMTP-key setup instructions.

---

## 22. Files Created and Modified

- **Documentation:** `docs/PROJECT_SPECIFICATION.md`, `docs/ADR/0008-cross-origin-authentication-and-csrf-strategy.md`, `docs/ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md`, `docs/API_DOCUMENTATION.md`, `docs/DATABASE_DESIGN.md`, `docs/ARCHITECTURE.md`, `docs/SOCKET_EVENTS.md`, `docs/reports/AUTH_IMPLEMENTATION_REPORT.md`, `backend/README.md`, `frontend/README.md`, `backend/.env.example`.
- **Backend (`backend/src/`):** `config/env.ts`, `common/constants/{apiRoutes,errorCodes}.ts`, `common/errors/AppError.ts`, `common/utils/email.ts`, `database/redis/redisClient.ts`, `infrastructure/logger/logger.ts`, `infrastructure/email/*`, `infrastructure/rateLimit/*`, `infrastructure/socket/{socketEvents,socketServer}.ts`, `middleware/errorHandler.ts`, `modules/auth/**/*`, `app.ts`, `server.ts`.
- **Backend Tests (`backend/tests/`):** `helpers/testEnv.ts`, `e2e/testAuthServer.ts`, updated `env.test.ts`, `errorHandler.test.ts`, `serverLifecycle.test.ts`, `app.test.ts`, `health.test.ts`, `validation.test.ts`, `socket.test.ts`, plus new `authValidation.test.ts`, `passwordAndOtp.test.ts`, `tokenAndCsrf.test.ts`, `tokenRevocationStore.test.ts`, `emailProvider.test.ts`, `rateLimiter.test.ts`, `authMongooseModels.test.ts`, `authService.test.ts`, `auth.test.ts`.
- **Frontend (`frontend/src/` & `frontend/tests/`):** `app/providers/AppProviders.tsx`, `app/router/{router,lazyPages}.tsx`, `app/store/store.ts`, `components/atoms/{Input,PasswordInput,RouteFallback}.tsx`, `components/molecules/FormField.tsx`, `components/organisms/AppHeader.tsx`, `features/auth/**/*`, `hooks/useAuthenticatedSocket.ts`, `layouts/AppLayout.tsx`, `lib/toast.ts`, `pages/{LandingPage,RegisterPage,VerifyEmailPage,LoginPage,DashboardPage}.tsx`, `services/api/baseApi.ts`, `services/socket/socketEvents.ts`, `types/api.ts`, `playwright.config.ts`, `tests/setup.ts`, `tests/mocks/handlers.ts`, `tests/unit/{authForms,authSessionAndGuards}.test.tsx`, `tests/e2e/{smoke,auth}.spec.ts`.

---

## 23. Known Limitations & Follow-Up Work

1. **Live End-to-End Inbox Receipt:** Automated tests use `MockEmailProvider` per testing guidelines, and live Brevo SMTP authentication/TLS was verified via `transporter.verify()`; an actual registration email has not yet been confirmed received inside `anti26886@gmail.com` or an external inbox during this session.
2. **Cross-Site Cookie Blocking:** When deploying frontend (`*.vercel.app`) and backend (`*.onrender.com`) on separate registrable domains, Safari/strict third-party cookie policies may block `SameSite=None` cookies; configuring custom same-site subdomains (`app.*` and `api.*`) with `COOKIE_SAME_SITE=lax` and `COOKIE_DOMAIN` is recommended for production.
3. **Render Reverse Proxy:** Set `TRUST_PROXY=1` (or `true`) in Render environment variables so IP-based rate limiting keys on client IPs rather than Render's proxy IP.
4. **Follow-Up Feature:** Implement user profile preferences and room creation/membership (`rooms` module) building on `authenticateHttp`, `socket.data.user`, and `ProtectedRoute`.
