# Voxora Backend

The server-side modular monolith application for **Voxora**, built with Node.js, TypeScript (strict mode), Express 5, Socket.IO, Mongoose, `node-redis`, BullMQ, Argon2id, `jose`, Nodemailer, Zod, and Pino.

For full engineering standards, SOLID rules, and Request/Response DTO contracts, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Expose the versioned HTTP REST API (`/api/v1`) with security headers (`helmet`), configurable `trust proxy`, explicit CORS allowlist (`credentials: true`), cookie parsing (`cookie-parser`), bounded body parsing (`100kb`), request ID correlation logging (with OTP/credential/SMTP redaction), reusable Zod validation, and centralized error handling.
- Provide complete user registration, **Brevo SMTP email OTP verification**, **forgot-password & single-use password reset**, Argon2id password hashing, JWT access tokens, `HttpOnly` rotating refresh tokens with family reuse detection, Redis `jti`/user revocation, **Redis temporary email OTP storage**, cross-origin CSRF enforcement, **Upstash Redis-backed rate limiting**, transactional **Room Management** (create, join by CSPRNG `VX-XXXXXX` code, list, inspect, leave), and **Poll Management** (draft creation, draft editing with preserved option IDs, atomic publish/close lifecycle, owner-only mutations, member read access, cursor pagination).
- Authenticate Socket.IO handshakes using the shared JWT + Redis revocation service and enforce per-user and per-socket event rate limits.
- Distinguish liveness (`/api/v1/health`, `/live`) from dependency readiness (`/api/v1/health/ready`).

## Technology Stack

- **Runtime & HTTP:** Node.js, TypeScript (strict mode), Express 5, Socket.IO, `cookie-parser`
- **Database & Redis:** MongoDB Atlas via **Mongoose** ([ADR 0001](../docs/ADR/0001-mongodb-access-layer-mongoose.md)), managed Upstash Redis via **`node-redis`** ([ADR 0002](../docs/ADR/0002-redis-client-node-redis.md)), background jobs via **BullMQ** ([ADR 0003](../docs/ADR/0003-background-job-processing-bullmq.md))
- **Auth, Security & Email:** `argon2` (Argon2id), `jose` (HS256 JWT), `nodemailer` (Brevo SMTP STARTTLS), Zod, Helmet, CORS, Pino, `pino-http`
- **Quality & Testing:** ESLint, Prettier, Vitest, Supertest, `socket.io-client` — see [ADR 0006](../docs/ADR/0006-backend-testing-vitest-supertest.md)

## Prerequisites

- Node.js `>=22.12.0` and npm `>=10`
- A MongoDB Atlas cluster URI (`MONGODB_URI`) for `development` or `production`
- An Upstash Redis (or Redis-compatible) URL (`REDIS_URL`, `rediss://...`) — required in `production`, recommended in `development`
- A verified Brevo account and SMTP key for live registration OTP emails

## Installation

```bash
cd backend
npm install
```

## Environment Configuration

Create `backend/.env` from `backend/.env.example` before starting the server locally (never commit `.env`):

```bash
cd backend
cp .env.example .env
```

### Core & Database Variables

| Variable                                                       | Description                                                                           | Requirement                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------- |
| `NODE_ENV`                                                     | `development`, `test`, or `production`                                                | Default `development`                  |
| `APP_NAME`, `HOST`, `PORT`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS` | Server binding, logging, graceful shutdown                                            | `PORT` required                        |
| `TRUST_PROXY`                                                  | Express `trust proxy` (`true`, `false`, or hop count — set `1`/`true` behind Render!) | Default `false`                        |
| `CORS_ORIGIN`                                                  | Comma-separated trusted `http`/`https` origins (no `*`)                               | Required                               |
| `MONGODB_URI`                                                  | MongoDB Atlas URI                                                                     | Required in dev & prod                 |
| `REDIS_URL`                                                    | Redis / Upstash `rediss://` URI                                                       | Required in prod; optional in dev/test |

### Authentication, Cookie & CSRF Variables

| Variable                                                                                | Description                                                 | Default / Requirement             |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| `JWT_ACCESS_SECRET`                                                                     | HS256 signing secret (>= 32 chars)                          | Required in dev & prod            |
| `JWT_ACCESS_TTL_SECONDS`                                                                | Access token lifetime in seconds                            | `900` (15m)                       |
| `JWT_ISSUER`, `JWT_AUDIENCE`                                                            | JWT issuer and audience claims                              | `voxora-api`, `voxora-client`     |
| `REFRESH_TOKEN_HMAC_SECRET`                                                             | HMAC secret for hashing refresh tokens (>= 32 chars)        | Required in dev & prod            |
| `REFRESH_TOKEN_TTL_SECONDS`                                                             | Refresh session lifetime in seconds                         | `604800` (7d)                     |
| `OTP_HMAC_SECRET`                                                                       | HMAC secret for hashing registration OTPs (>= 32 chars)     | Required in dev & prod            |
| `OTP_TTL_SECONDS`, `OTP_MAX_ATTEMPTS`, `OTP_RESEND_COOLDOWN_SECONDS`, `OTP_MAX_RESENDS` | OTP expiry, attempt cap, cooldown, resend cap               | `600`, `5`, `60`, `5`             |
| `CSRF_HMAC_SECRET`                                                                      | HMAC secret for signed `voxora_csrf` cookies (>= 32 chars)  | Required in dev & prod            |
| `COOKIE_SAME_SITE`, `COOKIE_DOMAIN`                                                     | Cookie `SameSite` (`lax`/`none`/`strict`) & optional domain | `none` in prod, `lax` in dev/test |

### Brevo SMTP Email Delivery Variables

| Variable                                               | Description                                                 | Example / Requirement    |
| ------------------------------------------------------ | ----------------------------------------------------------- | ------------------------ |
| `SMTP_HOST`                                            | Brevo SMTP relay host (Gmail SMTP hosts are rejected)       | `smtp-relay.brevo.com`   |
| `SMTP_PORT`                                            | Brevo STARTTLS port                                         | `587`                    |
| `SMTP_USER`                                            | Brevo SMTP login                                            | `<login>@smtp-brevo.com` |
| `SMTP_PASS`                                            | Brevo SMTP key (NOT a Brevo REST API key or Gmail password) | Secret (`xsmtpsib-...`)  |
| `EMAIL_FROM_NAME`                                      | Sender display name                                         | `Voxora`                 |
| `EMAIL_FROM_ADDRESS`                                   | Verified sender email in Brevo                              | `anti26886@gmail.com`    |
| `SMTP_CONNECTION_TIMEOUT_MS`, `SMTP_SOCKET_TIMEOUT_MS` | SMTP connect/socket timeouts (ms)                           | `10000`, `15000`         |

### Brevo Sender Verification & SMTP Setup Steps

1. Sign in to Brevo and navigate to **Senders, Domains & Dedicated IPs -> Senders**.
2. Add and verify the sender address (`anti26886@gmail.com`) via Brevo's verification email before sending live OTP emails.
3. Navigate to **SMTP & API -> SMTP** in Brevo to view your SMTP Login (`SMTP_USER`) and generate an **SMTP Key** (`SMTP_PASS`). Do **not** use a Brevo REST API v3 key or a Gmail password as `SMTP_PASS`.
4. Set `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`, `EMAIL_FROM_NAME=Voxora`, and `EMAIL_FROM_ADDRESS=anti26886@gmail.com` in `backend/.env` (and Render production secrets).

### Rate Limiting Variables & Redis Failure Behavior

- `RATE_LIMIT_FAIL_MODE`: `closed` (default, mandatory in `production`) or `memory_fallback` (allowed only in non-production).
- When `REDIS_URL` is configured (or in `production`) and Redis is unreachable or times out, rate-limited endpoints and token revocation checks **fail closed (`503 SERVICE_UNAVAILABLE`)** so rate limits cannot be bypassed.
- Bounded `InMemoryRateLimiter` is used only when `REDIS_URL` is unconfigured in `development`/`test` or `RATE_LIMIT_FAIL_MODE=memory_fallback` in non-production.
- Individual limit/window overrides: `RATE_LIMIT_REGISTER_IP_MAX`/`WINDOW_SECONDS`, `RATE_LIMIT_REGISTER_EMAIL_*`, `RATE_LIMIT_LOGIN_IP_*`, `RATE_LIMIT_LOGIN_EMAIL_*`, `RATE_LIMIT_VERIFY_OTP_IP_*`, `RATE_LIMIT_VERIFY_OTP_EMAIL_*`, `RATE_LIMIT_RESEND_OTP_IP_*`, `RATE_LIMIT_RESEND_OTP_EMAIL_*`, `RATE_LIMIT_REFRESH_IP_*`, `RATE_LIMIT_SENSITIVE_AUTH_*`, `RATE_LIMIT_SOCKET_HANDSHAKE_IP_*`, `RATE_LIMIT_SOCKET_USER_EVENT_*`, `RATE_LIMIT_SOCKET_CONNECTION_EVENT_*`, `RATE_LIMIT_ROOM_CREATE_IP_*`, `RATE_LIMIT_ROOM_CREATE_USER_*`, `RATE_LIMIT_ROOM_JOIN_IP_*`, `RATE_LIMIT_ROOM_JOIN_USER_*`, `RATE_LIMIT_POLL_CREATE_IP_*`, `RATE_LIMIT_POLL_CREATE_USER_*`, `RATE_LIMIT_POLL_MUTATION_USER_*`, `RATE_LIMIT_VOTE_SUBMIT_IP_*`, `RATE_LIMIT_VOTE_SUBMIT_USER_*`, `RATE_LIMIT_POLL_RESULTS_IP_*`, `RATE_LIMIT_CHAT_SEND_IP_*`, `RATE_LIMIT_CHAT_SEND_USER_*`, `RATE_LIMIT_CHAT_READ_IP_*`, `RATE_LIMIT_CHAT_MUTATION_USER_*`.

## Starting, Testing, and Building

- **Development server:** `npm run dev`
- **Production build:** `npm run build`
- **Production start:** `npm start`
- **Tests:** `npm run test` (uses `MockEmailProvider`, `InMemoryRateLimiter` / mock Redis clients, and in-memory repository fakes for unit/HTTP tests, plus real Redis Lua integration tests against `TEST_REDIS_URL` or `redis://127.0.0.1:6379`, e.g. `docker run -d -p 6379:6379 redis:7-alpine`)
- **Type check / Lint / Format:** `npm run typecheck`, `npm run lint`, `npm run format:check`

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Database Design](../docs/DATABASE_DESIGN.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
- [Auth Implementation Report](../docs/reports/AUTH_IMPLEMENTATION_REPORT.md)
