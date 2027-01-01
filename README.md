# Voxora

> **Every Voice Matters.**

Voxora is a full-stack real-time audience polling and room discussion web application built with TypeScript, React, Express, Socket.IO, MongoDB Atlas, and Redis. It combines structured live polling (inspired by Slido/Mentimeter workflows) with persistent room-based group chat (inspired by Discord/Slack spaces) inside authenticated, access-controlled rooms.

For the authoritative engineering baseline, see [docs/PROJECT_SPECIFICATION.md](docs/PROJECT_SPECIFICATION.md). For deep architectural analysis, data flows, traceability against the original assignment, and verification records, see the [Technical Implementation Report](docs/TECHNICAL_IMPLEMENTATION_REPORT.md).

---

## Features

All capabilities listed below are verified directly against the current repository source code.

### Authentication & Sessions

- User registration with strict password policy enforcement and Argon2id hashing
- Mandatory 6-digit email OTP verification via Brevo Transactional Email HTTPS API before account activation
- Redis-backed temporary OTP challenges (`600s` TTL, `5` max attempts, `60s` resend cooldown, `5` max resends per window)
- Full forgot-password and password-reset flow (`password_reset` purpose-isolated OTP -> single-use SHA-256 Redis reset grant with `300s` TTL -> atomic password hash update & `authVersion` increment -> immediate session revocation)
- Short-lived (`15m`) HS256 JWT access tokens held strictly in frontend Redux memory (never `localStorage` or `sessionStorage`)
- Opaque `256`-bit CSPRNG refresh tokens stored in `HttpOnly` cookies with atomic rotation, session-family reuse detection, and silent session restoration on page reload
- Single-session logout (`POST /api/v1/auth/logout`) and global session revocation (`POST /api/v1/auth/logout-all`) backed by Redis `jti` blacklists, user cutoff timestamps, and persistent MongoDB `authVersion` checks
- Cross-origin CSRF protection combining `Origin`/`Referer` allowlist validation with signed `HttpOnly` `voxora_csrf` cookies and `X-CSRF-Token` headers

### Room Management

- Room creation with multi-document ACID transactions (`rooms` + `room_members` owner record) and CSPRNG human-friendly join codes (`VX-XXXXXX`)
- Idempotent joining by normalized room code protected by a unique `(roomId, userId)` index and transactional `memberCount` updates
- Persistent **My Rooms** dashboard listing owned and joined rooms sorted by membership recency
- Room detail view featuring role badges (`owner` / `member`), copyable joining codes, shareable `/rooms/join?code=...` links, and real-time socket room synchronization
- Safe room leaving rules: regular members can leave freely; owners are blocked while other members remain (`409 ROOM_OWNER_CANNOT_LEAVE`); leaving as the sole remaining owner atomically deletes the empty room; departing users are evicted from live Socket.IO room channels

### Poll Management

- Owner-only draft poll creation (`2`–`10` unique options, `1`–`200` character question, `1`–`100` character option text)
- Draft editing (`PATCH`) preserving stable option ObjectIds for retained options
- Backend-enforced `draft -> active -> closed` poll lifecycle with conditional updates preventing illegal transitions or edits after publication
- Room-scoped poll listing with optional status filter (`draft` | `active` | `closed`) and Base64URL keyset cursor pagination

### Single-Choice Voting & Live Results

- Authenticated, member-scoped single-choice voting on `active` polls (no vote changes or withdrawals)
- Strictly one vote per user per poll enforced inside MongoDB ACID transactions via unique `{ pollId, userId }` index while atomically advancing `Poll.eventSequence`
- Contiguous-sequence Redis Lua aggregation (`voxora:poll:{pollId}:results`) + single-flight MongoDB snapshot fallback + best-effort BullMQ background reconciliation (`vote-reconciliation` queue)
- Backend-enforced result visibility policy:
  - `draft` polls hide results
  - Active polls withhold counts and percentages (`null`) from non-owner members who have not yet voted
  - Room owners see live active results immediately; voters see live results immediately after voting
  - All authorized room members see final results once a poll is `closed`
- Real-time `poll:results:updated` Socket.IO broadcasts routed only to entitled user sockets while active and to the full room upon closure

### Real-Time Chat

- Persistent room chat over HTTP (`/api/v1/rooms/:roomId/messages`) and Socket.IO acknowledgements (`chat:message:send`, `chat:message:edit`, `chat:message:delete`)
- Client-generated `clientMessageId` idempotency backed by a unique `(roomId, senderId, clientMessageId)` index to prevent duplicate sends across retries and reconnects
- Cursor-paginated reverse-chronological history retrieval
- Author-only message editing (`editedAt` indicator) and soft deletion (`deletedAt` with redacted content) broadcasted in real time (`chat:message:new`, `chat:message:updated`, `chat:message:deleted`)
- Ephemeral Redis-backed multi-tab room presence (`chat:presence:update`) and throttled/auto-expiring typing indicators (`chat:typing:update`, sender excluded)

### User Profiles & Notification Preferences (Current Scope)

- **User profiles:** Account identity (`id`, `email`, `displayName`, `emailVerified`, `status`, timestamps) is persisted in MongoDB `users`, exposed via `GET /api/v1/auth/me`, and displayed on the protected Dashboard (`DashboardPage`). Self-service profile editing (updating display name, avatars, or profile fields) is **not implemented** yet.
- **Chat notification preferences:** Per-user notification muting/disabling preferences and sound alerts are **not implemented** yet. The frontend provides global top-center toast notifications via `react-hot-toast` (`src/lib/toast.ts`) for authentication, room, poll, voting, and chat error actions; incoming chat messages do not trigger toast alerts or sound notifications.

---

## Technology Stack

Verified directly against [backend/package.json](backend/package.json) and [frontend/package.json](frontend/package.json):

| Category                      | Technologies & Libraries                                                                                                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend**                  | React `19.3`, TypeScript `~6.0`, Vite `8.4`, React Router `8.5`, Tailwind CSS `4.3` (`@tailwindcss/vite`), Radix UI `1.10`, Redux Toolkit `2.17` + RTK Query, React Hook Form `7.94`, `@hookform/resolvers`, Zod `4.6`, React Hot Toast `2.6`                                               |
| **Backend**                   | Node.js (`>=22.12.0` required by project setup & MSW v3), TypeScript `~6.0`, Express `5.3`, `cookie-parser`, `cors`, `helmet`, Zod `4.6`, Pino `10.4` + `pino-http`                                                                                                                         |
| **Database & Caching**        | MongoDB Atlas via Mongoose `9.13` ([ADR 0001](docs/ADR/0001-mongodb-access-layer-mongoose.md)), Redis / Upstash Redis via `redis` (`node-redis`) `6.4` ([ADR 0002](docs/ADR/0002-redis-client-node-redis.md)), BullMQ `6.9` ([ADR 0003](docs/ADR/0003-background-job-processing-bullmq.md)) |
| **Real-Time Communication**   | Socket.IO `4.8.4` (server) & Socket.IO Client `4.8.4` (frontend)                                                                                                                                                                                                                            |
| **Authentication & Security** | `argon2` (`Argon2id`), `jose` (`HS256` JWTs), `node:crypto` HMAC-SHA256 & CSPRNG, Brevo Transactional Email HTTPS API (`POST https://api.brevo.com/v3/smtp/email` via Node.js native `fetch` + `AbortSignal.timeout`) |
| **Testing**                   | Vitest `5.1`, Supertest `7.3`, React Testing Library `16.3`, `@testing-library/jest-dom`, `@testing-library/user-event`, MSW `3.0` (`msw/node`), `jsdom`, Playwright `1.66` (Chromium)                                                                                                      |
| **Development Tools**         | `tsx`, ESLint `10.17` (`typescript-eslint`, `eslint-config-prettier`), Prettier `3.10`                                                                                                                                                                                                      |

> **Note:** Load testing (`k6`) and OpenAPI/Swagger file generation are documented as planned work in [docs/PROJECT_SPECIFICATION.md](docs/PROJECT_SPECIFICATION.md) and are not currently installed or configured in the repository.

---

## Architecture Overview

Voxora uses a **modular monolith** backend architecture (`backend/`) paired with a feature-organized React SPA (`frontend/`). The backend executes HTTP REST endpoints, Socket.IO real-time transport, and the BullMQ reconciliation worker within one coordinated process lifecycle, enforcing strict module boundaries (`routes -> middleware -> controller -> service -> repository -> model`) and centralized `env.ts` validation.

```mermaid
flowchart LR
    Browser["React 19 SPA<br/>(Redux Toolkit + RTK Query + Tailwind/Radix)"]
    SocketClient["Socket.IO Client<br/>(In-memory Bearer JWT)"]

    subgraph Backend["Express 5 + Socket.IO Modular Monolith (backend/)"]
        API["REST API (/api/v1)<br/>Health · Auth · Rooms · Polls · Votes · Chat"]
        AuthGuard["JWT + authVersion + CSRF + Zod<br/>Middleware"]
        SocketSrv["Socket.IO Server<br/>Handshake Auth · Room Channels · Rate Limits"]
        Worker["BullMQ Worker<br/>(vote-reconciliation)"]
    end

    Mongo["MongoDB Atlas (Replica Set)<br/>users · refresh_sessions · rooms · room_members<br/>polls · votes · messages"]
    Redis["Redis / Upstash (node-redis)<br/>OTPs · Password Reset Grants · JWT Revocation<br/>Rate Limits · Poll Results Hash · Presence · Typing · BullMQ"]
    Brevo["Brevo Transactional Email HTTPS API<br/>(api.brevo.com/v3/smtp/email · HTTPS 443)"]

    Browser -->|"HTTPS + HttpOnly Refresh/CSRF Cookies + Bearer JWT"| AuthGuard --> API
    Browser --- SocketClient
    SocketClient -->|"WSS/Polling + auth.token"| SocketSrv

    API -->|"Mongoose + ACID TX"| Mongo
    API -->|"Lua Scripts / Keys"| Redis
    API -->|"OTP & Reset Emails"| Brevo
    API -.->|"Enqueue on Gap / Miss"| Worker
    SocketSrv -->|"Auth & Membership Checks / Chat Persistence"| Mongo
    SocketSrv -->|"Presence, Typing, Rate Limits"| Redis
    Worker -->|"Snapshot Rebuild TX"| Mongo
    Worker -->|"SET_REBUILT_RESULTS_LUA"| Redis
```

### Component Responsibilities

- **Frontend (`frontend/`):** Manages UI rendering, client-side Zod validation, Redux in-memory `accessToken`/`csrfToken` state, `HttpOnly` refresh mutex serialization in `baseApi`, live RTK Query cache patching via Socket.IO listeners, and top-center toast feedback.
- **Backend (`backend/`):** Owns all authentication, authorization, lifecycle rules, ACID database writes, rate limiting, transactional email dispatch, and WebSocket event validation. Never trusts client-supplied user IDs, roles, or timestamps.
- **MongoDB Atlas:** Authoritative durable system of record for users, hashed refresh sessions, rooms, room memberships, polls (`eventSequence`), unique votes, and chat messages.
- **Redis (`node-redis`):** Ephemeral verification state (OTPs and single-use password-reset grants), JWT revocation lists, atomic fixed-window rate limits, contiguous-watermark live poll result hashes, multi-tab room presence/typing state, and BullMQ coordination.
- **BullMQ (`vote-reconciliation`):** Best-effort asynchronous recovery queue that reconciles Redis poll result hashes from authoritative MongoDB snapshots when sequence gaps or post-commit cache sync failures occur.

---

## Repository Structure

```text
voxora/
├── .github/
│   └── workflows/               # CI/CD workflows (placeholder .gitkeep; pending setup)
├── backend/
│   ├── .env.example             # Safe backend environment template
│   ├── package.json
│   ├── vitest.config.ts
│   ├── src/
│   │   ├── app.ts               # Express 5 app assembly (Helmet, CORS, routers, error handler)
│   │   ├── server.ts            # Process bootstrap, DB/Redis connect, BullMQ & Socket.IO wiring, graceful shutdown
│   │   ├── common/              # API envelopes, AppError classes, constants, email utils, Zod validator helpers
│   │   ├── config/              # Zod environment schema & conditional validation (env.ts)
│   │   ├── database/            # Mongoose lifecycle + runInMongoTransaction; node-redis client lifecycle
│   │   ├── infrastructure/      # Pino logger, Brevo/Mock email providers, BullMQ factory, Lua rate limiters, Socket.IO server
│   │   ├── middleware/          # Request logger, 404 handler, centralized error handler
│   │   └── modules/             # Domain modules: health, auth, rooms, polls, votes, chat
│   └── tests/
│       ├── unit/                # Unit & domain validation/service tests
│       ├── integration/         # Supertest HTTP, Socket.IO, and real Redis Lua integration tests
│       ├── helpers/             # Shared test env helper
│       └── e2e/                 # Isolated E2E backend harness (testAuthServer.ts)
├── frontend/
│   ├── .env.example             # Safe public Vite environment template
│   ├── package.json
│   ├── playwright.config.ts     # Chromium E2E configuration (testAuthServer + vite preview)
│   ├── vite.config.ts           # Vite 8 + Tailwind v4 + Vitest jsdom configuration
│   ├── src/
│   │   ├── app/                 # Config, providers (Toaster + AuthBootstrap), router + lazy pages, Redux store
│   │   ├── components/          # Atomic Design UI (atoms, molecules, organisms, templates)
│   │   ├── features/            # Domain modules: auth, rooms, polls, chat
│   │   ├── hooks/               # Authenticated socket & room subscription hooks
│   │   ├── layouts/             # Application shell layout
│   │   ├── lib/                 # Centralized toast utilities
│   │   ├── pages/               # Route views (Landing, Status, Auth flows, Dashboard, Rooms, RoomDetail, NotFound)
│   │   ├── services/            # RTK Query baseApi (refresh mutex) & Socket.IO client/events
│   │   ├── styles/              # CSS design tokens & Tailwind v4 entry
│   │   └── types/               # Shared frontend API contracts
│   └── tests/
│       ├── unit/                # Vitest + React Testing Library + MSW tests
│       ├── mocks/               # MSW request handlers
│       └── e2e/                 # Playwright end-to-end user journey specs
├── docs/
│   ├── PROJECT_SPECIFICATION.md
│   ├── ARCHITECTURE.md
│   ├── API_DOCUMENTATION.md
│   ├── DATABASE_DESIGN.md
│   ├── SOCKET_EVENTS.md
│   ├── TECHNICAL_IMPLEMENTATION_REPORT.md
│   ├── ADR/                     # Accepted ADRs (0001–0013)
│   └── reports/                 # Feature-stage implementation records
└── README.md
```

---

## Prerequisites

- **Node.js `>=22.12.0`** and **npm `>=10`** (verified locally on Node `v22.24.0` / npm `10.9.9`; required for MSW v3 ESM execution — note that neither `package.json` enforces `"engines"`).
- **MongoDB Replica Set (`MONGODB_URI`):** Required when `NODE_ENV=development` or `production`. Room creation/leave and vote submission use multi-document ACID transactions (`runInMongoTransaction`), which require a MongoDB replica-set deployment such as **MongoDB Atlas** (a standalone local `mongod` without replica-set initialization will fail transactional writes).
- **Redis / Upstash Redis (`REDIS_URL`):** Mandatory in `production`. Optional in `development` (omitting `REDIS_URL` disables BullMQ reconciliation and switches OTP/rate-limit/ephemeral stores to in-memory implementations; if `REDIS_URL` is configured, Redis must be reachable or auth/rate-limited paths fail closed with `503`). **A running local or test Redis instance** (default `redis://127.0.0.1:6379`) is required to run the backend `npm run test` integration suites (`redisOtpStore`, `redisVoteResults`, `redisChatState`, `authRedisFlow`).
- **Brevo Account (HTTPS API):** Required in `development` and `production` (`BREVO_API_KEY`, `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`) with a verified sender email for sending OTP verification and password-reset emails over HTTPS (`443`, compatible with Render Free).
- **Playwright Chromium Binaries:** Required when running `npm run test:e2e` in `frontend/`.

---

## Installation and Local Setup

### 1. Clone the repository

```bash
git clone <repository-url>
cd voxora
```

### 2. Install backend dependencies

```bash
cd backend
npm install
```

### 3. Install frontend dependencies

```bash
cd ../frontend
npm install
```

### 4. Configure backend environment variables

Copy the safe template and populate your own development values:

```bash
cd ../backend
cp .env.example .env
```

Edit `backend/.env` with:

- Your MongoDB Atlas replica-set URI (`MONGODB_URI`)
- Your Redis/Upstash connection URI (`REDIS_URL`, e.g., `redis://127.0.0.1:6379` locally or `rediss://...` for Upstash)
- Four distinct random secrets of at least 32 characters for `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_HMAC_SECRET`, `OTP_HMAC_SECRET`, and `CSRF_HMAC_SECRET`
- Valid Brevo HTTPS API credentials (`BREVO_API_KEY` from Brevo **SMTP & API -> API Keys**, and your verified `EMAIL_FROM_ADDRESS`)

### 5. Configure frontend environment variables (optional locally)

```bash
cd ../frontend
cp .env.example .env
```

The defaults in [frontend/.env.example](frontend/.env.example) (`http://localhost:4000/api/v1` and `http://localhost:4000`) already match the default backend local configuration.

### 6. Start the backend server

```bash
cd ../backend
npm run dev
```

`tsx watch` automatically loads `backend/.env` via `--env-file-if-exists=.env`. Verify health at `http://127.0.0.1:4000/api/v1/health` and dependency readiness at `http://127.0.0.1:4000/api/v1/health/ready`.

### 7. Start the frontend development server

In a separate terminal:

```bash
cd frontend
npm run dev
```

### 8. Access the application locally

Open Vite's local URL (typically `http://localhost:5173`, matching the default `CORS_ORIGIN=http://localhost:5173` in `backend/.env.example`).

---

## Environment Variables

Templates are provided in [backend/.env.example](backend/.env.example) and [frontend/.env.example](frontend/.env.example). Every variable below is verified directly against [backend/src/config/env.ts](backend/src/config/env.ts) and [frontend/src/app/config/env.ts](frontend/src/app/config/env.ts).

> **Security Rule:** Never commit `.env` files, Brevo API keys, or HMAC/JWT secrets, and **never** put backend secrets into `VITE_*` variables (Vite inlines every `VITE_*` variable into public browser bundles).

### Backend Core & Database Variables

| Variable              | Purpose                                                                               | Requirement                              | Sensitivity | Safe Example Placeholder                                                                       |
| --------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `NODE_ENV`            | Runtime mode (`development` \| `test` \| `production`)                                | Default `development`                    | Public      | `development`                                                                                  |
| `APP_NAME`            | Service identifier for health & Pino logs                                             | Default `voxora-backend`                 | Public      | `voxora-backend`                                                                               |
| `HOST`                | HTTP server bind address                                                              | Default `127.0.0.1`                      | Public      | `127.0.0.1`                                                                                    |
| `PORT`                | HTTP server listen port (`1`–`65535`)                                                 | **Required**                             | Public      | `4000`                                                                                         |
| `LOG_LEVEL`           | Pino log verbosity (`fatal`..`silent`)                                                | Default `info`                           | Public      | `info`                                                                                         |
| `SHUTDOWN_TIMEOUT_MS` | Graceful shutdown force-exit timer (`500`–`60000`)                                    | Default `10000`                          | Public      | `10000`                                                                                        |
| `TRUST_PROXY`         | Express `trust proxy` (`true`, `false`, or hop integer; set `1`/`true` behind Render) | Default `false`                          | Public      | `false`                                                                                        |
| `CORS_ORIGIN`         | Comma-separated allowed HTTP/HTTPS origins (wildcard `*` forbidden)                   | **Required**                             | Public      | `http://localhost:5173`                                                                        |
| `MONGODB_URI`         | MongoDB Atlas replica-set URI (`mongodb://` or `mongodb+srv://`)                      | **Required** in dev & prod               | **Secret**  | `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/voxora_dev?retryWrites=true&w=majority` |
| `REDIS_URL`           | Redis/Upstash URI (`redis://` or `rediss://`)                                         | **Required** in prod; recommended in dev | **Secret**  | `rediss://default:<token>@<host>:<port>`                                                       |

### Backend Authentication, OTP, Cookies & CSRF Variables

| Variable                      | Purpose                                                             | Requirement                              | Sensitivity | Safe Example Placeholder      |
| ----------------------------- | ------------------------------------------------------------------- | ---------------------------------------- | ----------- | ----------------------------- |
| `JWT_ACCESS_SECRET`           | HS256 access token signing secret (`>=32` chars)                    | **Required** in dev & prod               | **Secret**  | `<random-min-32-char-secret>` |
| `JWT_ACCESS_TTL_SECONDS`      | Access token lifetime (`60`–`3600`s)                                | Default `900` (`15m`)                    | Public      | `900`                         |
| `JWT_ISSUER`                  | JWT `iss` claim                                                     | Default `voxora-api`                     | Public      | `voxora-api`                  |
| `JWT_AUDIENCE`                | JWT `aud` claim                                                     | Default `voxora-client`                  | Public      | `voxora-client`               |
| `REFRESH_TOKEN_HMAC_SECRET`   | HMAC-SHA256 secret for hashing opaque refresh tokens (`>=32` chars) | **Required** in dev & prod               | **Secret**  | `<random-min-32-char-secret>` |
| `REFRESH_TOKEN_TTL_SECONDS`   | Refresh session TTL (`300`–`2592000`s)                              | Default `604800` (`7d`)                  | Public      | `604800`                      |
| `OTP_HMAC_SECRET`             | HMAC-SHA256 secret for email OTP hashes (`>=32` chars)              | **Required** in dev & prod               | **Secret**  | `<random-min-32-char-secret>` |
| `OTP_TTL_SECONDS`             | OTP expiration (`60`–`3600`s)                                       | Default `600` (`10m`)                    | Public      | `600`                         |
| `OTP_MAX_ATTEMPTS`            | Max failed verification tries per challenge (`1`–`20`)              | Default `5`                              | Public      | `5`                           |
| `OTP_RESEND_COOLDOWN_SECONDS` | Cooldown between OTP resends (`10`–`600`s)                          | Default `60`                             | Public      | `60`                          |
| `OTP_MAX_RESENDS`             | Max OTP resends per window (`1`–`20`)                               | Default `5`                              | Public      | `5`                           |
| `CSRF_HMAC_SECRET`            | HMAC secret signing the `HttpOnly` CSRF cookie (`>=32` chars)       | **Required** in dev & prod               | **Secret**  | `<random-min-32-char-secret>` |
| `COOKIE_SAME_SITE`            | `lax` \| `none` \| `strict` (cookies always `Secure: true` in prod) | Default `none` (prod) / `lax` (dev/test) | Public      | `lax`                         |
| `COOKIE_DOMAIN`               | Optional domain attribute for auth cookies                          | Optional                                 | Public      | `.voxora.example.com`         |

### Backend Brevo Transactional Email Variables (HTTPS API)

| Variable               | Purpose                                                                          | Requirement                | Sensitivity | Safe Example Placeholder |
| ---------------------- | -------------------------------------------------------------------------------- | -------------------------- | ----------- | ------------------------ |
| `BREVO_API_KEY`        | Brevo REST API v3 key sent in `api-key` header (NOT an SMTP key or `VITE_*` var) | **Required** in dev & prod | **Secret**  | `<brevo-api-key>`        |
| `EMAIL_FROM_NAME`      | Outgoing sender display name                                                     | **Required** in dev & prod | Public      | `Voxora`                 |
| `EMAIL_FROM_ADDRESS`   | Brevo-verified sender email address                                              | **Required** in dev & prod | Public      | `sender@example.com`     |
| `BREVO_API_TIMEOUT_MS` | HTTPS request timeout (`1000`–`60000`ms via `AbortSignal.timeout`)               | Default `10000`            | Public      | `10000`                  |

> **Why HTTPS API instead of SMTP:** Render Free blocks outbound SMTP ports `25`, `465`, and `587` (`ETIMEDOUT` connection timeouts). Communicating with `https://api.brevo.com/v3/smtp/email` over HTTPS (`443`) works cleanly on Render Free. See [backend/README.md](backend/README.md#brevo-https-api-email--production-deployment-guide) for full Brevo API key, Render deployment, verification, and error troubleshooting steps.

### Backend Rate Limiting Variables

All rate-limit settings are optional in `backend/.env` with safe built-in defaults in [backend/src/config/env.ts](backend/src/config/env.ts):

- **`RATE_LIMIT_FAIL_MODE`**: `closed` (default; mandatory in `production`) or `memory_fallback` (allowed only in non-production).
- **Rule pairs (`*_MAX` and `*_WINDOW_SECONDS`):**
  - **Auth:** `RATE_LIMIT_REGISTER_IP_*` (`5`/`900s`), `RATE_LIMIT_REGISTER_EMAIL_*` (`3`/`900s`), `RATE_LIMIT_LOGIN_IP_*` (`10`/`900s`), `RATE_LIMIT_LOGIN_EMAIL_*` (`5`/`900s`), `RATE_LIMIT_VERIFY_OTP_IP_*` (`20`/`900s`), `RATE_LIMIT_VERIFY_OTP_EMAIL_*` (`10`/`900s`), `RATE_LIMIT_RESEND_OTP_IP_*` (`5`/`900s`), `RATE_LIMIT_RESEND_OTP_EMAIL_*` (`3`/`900s`), `RATE_LIMIT_REFRESH_IP_*` (`30`/`900s`), `RATE_LIMIT_SENSITIVE_AUTH_*` (`30`/`900s`).
  - **Socket.IO:** `RATE_LIMIT_SOCKET_HANDSHAKE_IP_*` (`20`/`60s`), `RATE_LIMIT_SOCKET_USER_EVENT_*` (`60`/`10s`), `RATE_LIMIT_SOCKET_CONNECTION_EVENT_*` (`30`/`10s`).
  - **Rooms & Polls:** `RATE_LIMIT_ROOM_CREATE_IP_*` (`20`/`900s`), `RATE_LIMIT_ROOM_CREATE_USER_*` (`10`/`900s`), `RATE_LIMIT_ROOM_JOIN_IP_*` (`20`/`900s`), `RATE_LIMIT_ROOM_JOIN_USER_*` (`15`/`900s`), `RATE_LIMIT_POLL_CREATE_IP_*` (`30`/`900s`), `RATE_LIMIT_POLL_CREATE_USER_*` (`20`/`900s`), `RATE_LIMIT_POLL_MUTATION_USER_*` (`40`/`900s`).
  - **Voting & Chat:** `RATE_LIMIT_VOTE_SUBMIT_IP_*` (`120`/`900s`), `RATE_LIMIT_VOTE_SUBMIT_USER_*` (`60`/`900s`), `RATE_LIMIT_POLL_RESULTS_IP_*` (`300`/`900s`), `RATE_LIMIT_CHAT_SEND_IP_*` (`60`/`60s`), `RATE_LIMIT_CHAT_SEND_USER_*` (`30`/`60s`), `RATE_LIMIT_CHAT_READ_IP_*` (`120`/`60s`), `RATE_LIMIT_CHAT_MUTATION_USER_*` (`30`/`60s`).

### Test Harness Variables

| Variable           | Used By                                                                | Purpose                                                  | Default                  |
| ------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------ |
| `TEST_REDIS_URL`   | `backend/tests/integration/*.test.ts`                                  | Redis server URL for real Redis Lua integration suites   | `redis://127.0.0.1:6379` |
| `E2E_BACKEND_PORT` | `frontend/playwright.config.ts`, `backend/tests/e2e/testAuthServer.ts` | Port used by the isolated Playwright E2E backend harness | `4000`                   |

### Frontend Environment Variables (`VITE_*`)

Every frontend variable is **public** and compiled into client assets by Vite:

| Variable            | Purpose                                          | Requirement | Sensitivity | Safe Example / Default         |
| ------------------- | ------------------------------------------------ | ----------- | ----------- | ------------------------------ |
| `VITE_APP_NAME`     | Application title displayed in UI header & shell | Optional    | Public      | `Voxora`                       |
| `VITE_API_BASE_URL` | Backend REST `/api/v1` base URL                  | Optional    | Public      | `http://localhost:4000/api/v1` |
| `VITE_SOCKET_URL`   | Backend Socket.IO server origin                  | Optional    | Public      | `http://localhost:4000`        |

---

## Available Scripts

### Backend (`backend/package.json`)

| Script                 | Underlying Command                                  | Purpose                                                                     |
| ---------------------- | --------------------------------------------------- | --------------------------------------------------------------------------- |
| `npm run dev`          | `tsx watch --env-file-if-exists=.env src/server.ts` | Start backend dev server with file watching and `.env` loading              |
| `npm run build`        | `tsc -p tsconfig.build.json`                        | Compile TypeScript production output to `backend/dist/`                     |
| `npm run start`        | `node --env-file-if-exists=.env dist/server.js`     | Run compiled production server                                              |
| `npm run typecheck`    | `tsc --noEmit`                                      | Run strict TypeScript type checks across `src/` and `tests/`                |
| `npm run lint`         | `eslint .`                                          | Run ESLint across backend files                                             |
| `npm run format`       | `prettier --write .`                                | Format backend files with Prettier                                          |
| `npm run format:check` | `prettier --check .`                                | Verify Prettier formatting                                                  |
| `npm run test`         | `vitest run`                                        | Execute unit, HTTP/Socket integration, and real Redis Lua integration tests |
| `npm run test:watch`   | `vitest`                                            | Run Vitest in watch mode                                                    |

### Frontend (`frontend/package.json`)

| Script                 | Underlying Command           | Purpose                                                                                 |
| ---------------------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| `npm run dev`          | `vite`                       | Start Vite development server                                                           |
| `npm run build`        | `tsc --noEmit && vite build` | Run strict typecheck and produce production bundle in `frontend/dist/`                  |
| `npm run preview`      | `vite preview`               | Serve compiled `frontend/dist/` locally                                                 |
| `npm run typecheck`    | `tsc --noEmit`               | Run strict TypeScript type checks                                                       |
| `npm run lint`         | `eslint .`                   | Run ESLint with React Hooks & Refresh rules                                             |
| `npm run format`       | `prettier --write .`         | Format frontend files with Prettier                                                     |
| `npm run format:check` | `prettier --check .`         | Verify Prettier formatting                                                              |
| `npm run test`         | `vitest run`                 | Run Vitest + React Testing Library + MSW unit/integration suite                         |
| `npm run test:watch`   | `vitest`                     | Run Vitest in watch mode                                                                |
| `npm run test:e2e`     | `playwright test`            | Run Chromium E2E tests against `vite preview` and `backend/tests/e2e/testAuthServer.ts` |

---

## Application Usage

1. **Register & verify email:** Open `/register`, enter display name, email, and strong password, then submit the 6-digit OTP received via email on `/verify-email`.
2. **Sign in or recover password:** Sign in at `/login`, or click **Forgot password?** (`/forgot-password`) to complete the 3-step recovery flow (email -> OTP -> new password).
3. **Create or join a room:** From `/dashboard` or `/rooms`, click **Create room** to generate a unique `VX-XXXXXX` joining code, or enter/follow a shared code at `/rooms/join`.
4. **Manage polls (room owner):** Inside `/rooms/:roomId`, create draft polls, edit draft questions or options before publication, publish a poll (`active`) to open voting, and close active polls when finished.
5. **Cast a vote & inspect results:** Room members select an option on any `active` poll and submit once. Live tallies update immediately for the voter and room owner via Redis + Socket.IO; unvoted non-owner members see results only after voting or once the poll is closed.
6. **Participate in real-time room chat:** Send messages in the room chat panel with optimistic delivery feedback and automatic typing indicator clearance, edit or soft-delete your own messages inline, view online room members and live typing cues, and load older message pages via cursor pagination.

---

## API and Real-Time Communication

> **API Spec Note:** Complete HTTP endpoint contracts, DTO schemas, error codes, and Socket.IO event payloads are maintained in [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) and [docs/SOCKET_EVENTS.md](docs/SOCKET_EVENTS.md). An OpenAPI/Swagger specification file is not yet generated in this repository.

### REST API Overview (`/api/v1`)

| Module     | Base Prefix      | Implemented Endpoints                                                                                                                                                                                                                                                                  |
| ---------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Health** | `/api/v1/health` | `GET /`, `GET /live`, `GET /ready`                                                                                                                                                                                                                                                     |
| **Auth**   | `/api/v1/auth`   | `GET /csrf`, `POST /register`, `POST /verify-email`, `POST /resend-verification`, `POST /login`, `POST /refresh`, `POST /logout`, `POST /logout-all`, `GET /me`, `POST /forgot-password`, `POST /verify-password-reset-otp`, `POST /resend-password-reset-otp`, `POST /reset-password` |
| **Rooms**  | `/api/v1/rooms`  | `POST /`, `GET /`, `POST /join`, `GET /:roomId`, `DELETE /:roomId/membership/me`                                                                                                                                                                                                       |
| **Polls**  | `/api/v1/rooms`  | `POST /:roomId/polls`, `GET /:roomId/polls`, `GET /:roomId/polls/:pollId`, `PATCH /:roomId/polls/:pollId`, `POST /:roomId/polls/:pollId/publish`, `POST /:roomId/polls/:pollId/close`                                                                                                  |
| **Votes**  | `/api/v1/rooms`  | `POST /:roomId/polls/:pollId/votes`, `GET /:roomId/polls/:pollId/results`                                                                                                                                                                                                              |
| **Chat**   | `/api/v1/rooms`  | `POST /:roomId/messages`, `GET /:roomId/messages`, `PATCH /:roomId/messages/:messageId`, `DELETE /:roomId/messages/:messageId`                                                                                                                                                         |

### Socket.IO Event Families

| Direction            | Events                                                             | Responsibility                                                                     |
| -------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| **Client -> Server** | `room:join`, `room:leave`                                          | Authorize room membership and subscribe/unsubscribe socket from `room:{roomId}`    |
| **Client -> Server** | `chat:message:send`, `chat:message:edit`, `chat:message:delete`    | Mutate persistent messages with `SocketChatAck` confirmation                       |
| **Client -> Server** | `chat:typing:start`, `chat:typing:stop`                            | Update Redis auto-expiring typing state                                            |
| **Server -> Client** | `poll:results:updated`                                             | Deliver monotonic `resultVersion` snapshots to entitled room sockets               |
| **Server -> Client** | `chat:message:new`, `chat:message:updated`, `chat:message:deleted` | Broadcast persisted message creation, edits, and soft deletions                    |
| **Server -> Client** | `chat:typing:update`, `chat:presence:update`                       | Broadcast room typing users (sender filtered out) and online user counts           |
| **Server -> Client** | `room:error`, `system:error`                                       | Notify clients of membership eviction (`ROOM_ACCESS_DENIED`) or rate/system errors |

---

## Testing

### Backend Checks & Tests

Make sure a Redis server is reachable at `TEST_REDIS_URL` (defaults to `redis://127.0.0.1:6379`):

```bash
cd backend
npm run typecheck
npm run lint
npm run format:check
npm run test
npm run build
```

- `tests/unit/` verifies validators, models, OTP/grant stores, token/CSRF logic, and domain services (`MockEmailProvider` / in-memory fakes).
- `tests/integration/redis*.test.ts` and `authRedisFlow.test.ts` run directly against a real Redis instance to verify atomic Lua scripts, contiguous watermarks, TTLs, and OTP/revocation flows.
- `tests/integration/{app,auth,rooms,polls,votes,chat,chatSocket,voteSocket,socket,health,validation}.test.ts` run Supertest HTTP and `socket.io-client` flows against in-memory repositories and mock providers (no live MongoDB Atlas calls during automated `vitest run`).

### Frontend Checks, Unit Tests & Playwright E2E

```bash
cd frontend
npm run typecheck
npm run lint
npm run format:check
npm run test
npm run build
npm run test:e2e
```

- `npm run test` runs Vitest + React Testing Library + MSW (`jsdom`) unit/component integration suites.
- `npm run test:e2e` launches Playwright Chromium against `vite preview` (serving `frontend/dist/`) and the isolated E2E backend harness (`backend/tests/e2e/testAuthServer.ts`).
- If port `4000` is already occupied locally by a running dev server, rebuild `frontend/` with the matching alternate port before running Playwright, then restore the default build afterwards:

```bash
cd frontend
VITE_API_BASE_URL=http://localhost:4010/api/v1 VITE_SOCKET_URL=http://localhost:4010 npm run build
E2E_BACKEND_PORT=4010 npm run test:e2e
npm run build
```

See [Technical Implementation Report — Section 16](docs/TECHNICAL_IMPLEMENTATION_REPORT.md#16-testing-and-verification) for exact command results observed in this workspace.

---

## Security

Implemented security controls verified in code:

- **Password storage:** Argon2id (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`) plus dummy password verification on unknown login emails to reduce timing side channels.
- **Session & token lifecycle:** `15m` in-memory HS256 JWT access tokens + `256`-bit CSPRNG `HttpOnly` refresh cookies (`Path=/api/v1/auth`) stored only as HMAC-SHA256 hashes with atomic rotation and reuse-triggered family revocation.
- **Authentication versioning:** Persistent `authVersion` counter on `users` and `refresh_sessions`, included in JWT claims and verified authoritatively against user state on both HTTP requests and Socket.IO handshakes (failing closed on lookup failure).
- **OTP & password reset:** CSPRNG 6-digit OTPs hashed via HMAC-SHA256 bound to `(purpose, normalizedEmail, otp)`, verified atomically via Redis Lua, isolated per purpose (`registration` vs `password_reset`), paired with single-use `256`-bit SHA-256 hashed reset grants consumed before Argon2id hashing and atomic `$inc: { authVersion: 1 }` password updates.
- **CSRF & CORS:** Strict `CORS_ORIGIN` allowlist (no wildcard `*`) with `credentials: true`; cookie-authenticated auth mutations verify both `Origin`/`Referer` allowlist and constant-time HMAC parity between `X-CSRF-Token` and the signed `HttpOnly` `voxora_csrf` cookie.
- **Input validation & HTTP hardening:** `helmet()`, `100kb` JSON/urlencoded body limits, Mongoose `strictQuery: true`, explicit Zod `z.strictObject` validation on params/query/body and Socket.IO payloads (`formatZodIssues`), and central `AppError` mapping preventing internal database leakage.
- **Rate limiting:** Atomic Redis Lua rate limits (`RATE_LIMIT_FAIL_MODE=closed` in production) across HTTP auth, room, poll, voting, and chat endpoints as well as Socket.IO handshakes, per-user events, and per-socket events.
- **Safe logging:** Pino redacts authorization headers, cookies, CSRF headers/tokens, passwords, password hashes, OTPs, reset tokens, chat message contents, Brevo `api-key` headers / `apiKey` fields, email HTML/text content, and database/Redis URIs (`censor: '[REDACTED]'`).

---

## Troubleshooting

- **Backend fails immediately on startup (`Invalid environment configuration`):**
  - Check `backend/.env` for required `PORT`, `CORS_ORIGIN`, `MONGODB_URI`, 32+ character auth secrets (`JWT_ACCESS_SECRET`, `REFRESH_TOKEN_HMAC_SECRET`, `OTP_HMAC_SECRET`, `CSRF_HMAC_SECRET`), and Brevo HTTPS settings (`BREVO_API_KEY`, `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`).
  - Ensure `CORS_ORIGIN` does not contain `*` and `EMAIL_FROM_ADDRESS` is a valid email address.
- **OTP email delivery fails (`503 EMAIL_DELIVERY_FAILED`):**
  - Confirm `EMAIL_FROM_ADDRESS` is verified in Brevo Senders and `BREVO_API_KEY` is a valid Brevo **API Key** (from **SMTP & API -> API Keys**, not an SMTP key).
  - Inspect backend logs for `provider: "brevo-http"`, `errorCategory` (`authentication_failed`, `bad_request`, `rate_limited`, `provider_error`, `timeout`, `network_error`, `invalid_configuration`, `invalid_response`), and `httpStatus`.
- **Room creation, leaving, or voting fails with MongoDB transaction errors:**
  - Verify `MONGODB_URI` targets a **MongoDB replica set** (e.g., MongoDB Atlas). Multi-document ACID transactions fail on standalone single-node `mongod` instances without replica set initialization.
- **Backend integration tests fail in `beforeAll` or auth endpoints return `503 SERVICE_UNAVAILABLE`:**
  - Verify Redis is running and reachable at `REDIS_URL` / `TEST_REDIS_URL` (`redis-cli ping` -> `PONG`). Remember that when `REDIS_URL` is configured, OTP/grant/revocation/rate-limiter paths fail closed (`503`) if Redis drops.
- **Frontend requests or Socket.IO connections fail with `403 CORS_FORBIDDEN` or `DISCONNECTED`:**
  - Confirm `CORS_ORIGIN` in `backend/.env` exactly matches the origin serving the frontend (`http://localhost:5173` for `vite dev`, or `http://localhost:4173` for `vite preview`), and verify `VITE_API_BASE_URL` / `VITE_SOCKET_URL` point to the running backend port.
- **Playwright `npm run test:e2e` fails to bind port `4000` or hits your dev backend:**
  - Stop any local server running on `4000`, or run Playwright using `E2E_BACKEND_PORT=4010` after building `frontend/` with `VITE_API_BASE_URL=http://localhost:4010/api/v1` and `VITE_SOCKET_URL=http://localhost:4010` as shown in [Testing](#testing).

---

## Roadmap and Project Status

### Implemented

- Full authentication lifecycle (registration, Brevo OTP email verification, Redis Lua OTPs, login/logout/logout-all, rotating refresh tokens, CSRF, `authVersion`, forgot-password/reset-password)
- Persistent rooms, join codes, membership roles, ACID transactions, and leave guards
- Poll creation, draft editing with preserved option IDs, publish/close lifecycle, and cursor pagination
- Single-choice voting, MongoDB transaction + `eventSequence` durability, Redis Lua contiguous-watermark aggregation, BullMQ `vote-reconciliation` recovery, backend result visibility enforcement, and live `poll:results:updated` broadcasts
- Persistent room chat, idempotent sending, cursor pagination, edit/soft-delete, and Redis-backed presence/typing indicators

### Pending / Not Implemented

- Self-service user profile editing (only read-only identity via `/api/v1/auth/me` is implemented)
- Per-user chat notification mute/disable preferences and sound settings
- OpenAPI / Swagger specification generation
- `k6` load testing suite
- Advanced poll types (multi-choice, ranked, timed polls) and moderator/role delegation (explicitly out of initial scope)

### Planned Next Infrastructure Stage

- GitHub Actions CI/CD pipelines (`.github/workflows/` currently holds only `.gitkeep`)
- Backend service deployment on **Render**
- Frontend static SPA deployment on **Vercel**

---

## License and Contribution

No `LICENSE` file is currently present in this repository, and both `backend/package.json` and `frontend/package.json` mark `"private": true`. Accordingly, no open-source license is declared or implied.

For architectural rules, coding conventions, and the ADR process required for significant design changes, consult [docs/PROJECT_SPECIFICATION.md](docs/PROJECT_SPECIFICATION.md) and [docs/ADR/README.md](docs/ADR/README.md).

---

**Next:** Read the full engineering breakdown in [docs/TECHNICAL_IMPLEMENTATION_REPORT.md](docs/TECHNICAL_IMPLEMENTATION_REPORT.md).
