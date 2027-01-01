# Voxora Backend

The server-side modular monolith application for **Voxora**, built with Node.js, TypeScript (strict mode), Express 5, Socket.IO, Mongoose, `node-redis`, BullMQ, Argon2id, `jose`, native `fetch` (Brevo Transactional Email HTTPS API), Zod, and Pino.

For full engineering standards, SOLID rules, and Request/Response DTO contracts, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Expose the versioned HTTP REST API (`/api/v1`) with security headers (`helmet`), configurable `trust proxy`, explicit CORS allowlist (`credentials: true`), cookie parsing (`cookie-parser`), bounded body parsing (`100kb`), request ID correlation logging (with OTP/credential/API-key redaction), reusable Zod validation, and centralized error handling.
- Provide complete user registration, **Brevo HTTPS API email OTP verification**, **forgot-password & single-use password reset**, Argon2id password hashing, JWT access tokens, `HttpOnly` rotating refresh tokens with family reuse detection, Redis `jti`/user revocation, **Redis temporary email OTP storage**, cross-origin CSRF enforcement, **Upstash Redis-backed rate limiting**, transactional **Room Management** (create, join by CSPRNG `VX-XXXXXX` code, list, inspect, leave), **Poll Management** (draft creation, draft editing with preserved option IDs, atomic publish/close lifecycle, owner-only mutations, member read access, cursor pagination), single-choice voting with live results, and persistent real-time chat.
- Authenticate Socket.IO handshakes using the shared JWT + Redis revocation service and enforce per-user and per-socket event rate limits.
- Distinguish liveness (`/api/v1/health`, `/live`) from dependency readiness (`/api/v1/health/ready`).

## Technology Stack

- **Runtime & HTTP:** Node.js, TypeScript (strict mode), Express 5, Socket.IO, `cookie-parser`
- **Database & Redis:** MongoDB Atlas via **Mongoose** ([ADR 0001](../docs/ADR/0001-mongodb-access-layer-mongoose.md)), managed Upstash Redis via **`node-redis`** ([ADR 0002](../docs/ADR/0002-redis-client-node-redis.md)), background jobs via **BullMQ** ([ADR 0003](../docs/ADR/0003-background-job-processing-bullmq.md))
- **Auth, Security & Email:** `argon2` (Argon2id), `jose` (HS256 JWT), Brevo Transactional Email HTTPS API v3 via Node.js native `fetch` + `AbortSignal.timeout` ([ADR 0014](../docs/ADR/0014-brevo-http-api-transactional-email.md)), Zod, Helmet, CORS, Pino, `pino-http`
- **Quality & Testing:** ESLint, Prettier, Vitest, Supertest, `socket.io-client` — see [ADR 0006](../docs/ADR/0006-backend-testing-vitest-supertest.md)

## Prerequisites

- Node.js `>=22.12.0` and npm `>=10`
- A MongoDB Atlas cluster URI (`MONGODB_URI`) for `development` or `production`
- An Upstash Redis (or Redis-compatible) URL (`REDIS_URL`, `rediss://...`) — required in `production`, recommended in `development`
- A Brevo account with a verified sender email and a Brevo **API key** (`BREVO_API_KEY`) for live registration and password-reset OTP emails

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

### Brevo Transactional Email HTTPS API Variables

| Variable               | Description                                                                      | Requirement            | Example / Placeholder           |
| ---------------------- | -------------------------------------------------------------------------------- | ---------------------- | ------------------------------- |
| `BREVO_API_KEY`        | Brevo REST API v3 key sent in `api-key` header (NOT an SMTP key or `VITE_*` var) | Required in dev & prod | Secret (`<your-brevo-api-key>`) |
| `EMAIL_FROM_NAME`      | Outgoing sender display name                                                     | Required in dev & prod | `Voxora`                        |
| `EMAIL_FROM_ADDRESS`   | Verified sender email address in Brevo                                           | Required in dev & prod | `sender@example.com`            |
| `BREVO_API_TIMEOUT_MS` | HTTPS request timeout enforced via `AbortSignal.timeout` (`1000`–`60000`ms)      | Optional (`10000`)     | `10000`                         |

> **Important:** `BREVO_API_KEY` is a backend-only secret. Never expose it to the frontend, never prefix it with `VITE_`, and never commit real API keys into `.env.example` or documentation.

## Brevo HTTPS API Email & Production Deployment Guide

### 1. Why SMTP Was Replaced

Voxora previously sent OTP emails via Nodemailer over Brevo SMTP (`smtp-relay.brevo.com:587`). On **Render Free**, outbound SMTP connections on ports `25`, `465`, and `587` are blocked at the network level, causing `BrevoSmtpEmailProvider` to fail with `ETIMEDOUT` (`Error: Connection timeout`) and return `503 EMAIL_DELIVERY_FAILED` on registration, OTP resend, and password reset.

### 2. Why HTTPS API Communication Fits Render Free

`BrevoHttpEmailProvider` sends transactional emails via standard outbound HTTPS (`POST https://api.brevo.com/v3/smtp/email` over port `443`) using Node.js native `fetch` and `AbortSignal.timeout`. Outbound HTTPS traffic on port `443` is allowed on Render Free without needing paid infrastructure or SMTP relay ports.

### 3. Obtaining a Brevo API Key and Verifying the Sender

1. Sign in to your Brevo account.
2. **Verify your sender address:** Open **Senders, Domains & Dedicated IPs -> Senders**, add your sender email (e.g. `EMAIL_FROM_ADDRESS`), and complete Brevo's verification email flow. Unverified sender addresses are rejected by Brevo's API (`400` response).
3. **Create a Brevo API key:** Open **SMTP & API -> API Keys** (do **not** use the **SMTP** tab's SMTP key), click **Generate a new API key**, name it (e.g., `voxora-prod-backend`), and copy the generated key once.

### 4. Configuring Environment Variables in Render

In the Render Dashboard for the Voxora backend service (**Environment** tab):

1. Add or update:
   - `BREVO_API_KEY` = your Brevo v3 API key (secret)
   - `EMAIL_FROM_NAME` = `Voxora`
   - `EMAIL_FROM_ADDRESS` = your Brevo-verified sender email address
   - `BREVO_API_TIMEOUT_MS` = `10000` (optional; defaults to `10000`)
2. Ensure required production variables are also present:
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `CORS_ORIGIN=https://<your-vercel-frontend-domain>`
   - `MONGODB_URI`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_HMAC_SECRET`, `OTP_HMAC_SECRET`, `CSRF_HMAC_SECRET`
3. Remove any leftover legacy SMTP variables (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_CONNECTION_TIMEOUT_MS`, `SMTP_SOCKET_TIMEOUT_MS`) from Render once migrated.
4. Save and redeploy. If `BREVO_API_KEY`, `EMAIL_FROM_NAME`, or `EMAIL_FROM_ADDRESS` is missing in `development` or `production`, backend startup fails immediately with `EnvValidationError` rather than falling back to SMTP or mock delivery.

### 5. Verifying Email Delivery in Production

1. Check `/api/v1/health/ready` returns `200 OK` after deployment.
2. Register a test account on the frontend (`/register`) or send a `POST /api/v1/auth/register` request.
3. Inspect Render logs for a structured Pino entry with `"provider": "brevo-http"`, `"purpose": "registration"`, `"httpStatus": 201`, `"messageId": "..."`, and `"msg": "OTP email dispatched"` (never contains API keys or OTPs).
4. Confirm the 6-digit OTP arrives in the recipient inbox and complete verification via `/verify-email` (or `POST /api/v1/auth/verify-email`).
5. Optionally inspect **Transactional -> Logs** in the Brevo dashboard to confirm delivery status.

### 6. Common Brevo API Error Scenarios

All provider failures map to HTTP `503` with `error.code = "EMAIL_DELIVERY_FAILED"` without exposing Brevo internal errors or secrets to clients. Check Render Pino logs (`provider: "brevo-http"`, `errorCategory`, `httpStatus`, `providerErrorCode`, `errName`, `errCode`):

| `errorCategory`         | Typical Cause                                                                                            | Recommended Action                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `invalid_configuration` | Missing/blank `BREVO_API_KEY` or `EMAIL_FROM_ADDRESS`, or non-HTTPS URL                                  | Verify Render environment variables and restart service                     |
| `authentication_failed` | HTTP `401`/`403` — invalid/revoked API key, SMTP key used instead of API key, or Brevo IP security block | Regenerate a v3 **API key** in Brevo and check Brevo Authorized IPs setting |
| `bad_request`           | HTTP `400` — unverified `EMAIL_FROM_ADDRESS` or invalid recipient payload                                | Confirm `EMAIL_FROM_ADDRESS` is verified in Brevo **Senders**               |
| `rate_limited`          | HTTP `429` — Brevo plan quota or burst rate limit exceeded                                               | Inspect Brevo account quota / plan limits                                   |
| `provider_error`        | HTTP `5xx` — temporary Brevo API outage                                                                  | Retry registration/resend once Brevo recovers                               |
| `timeout`               | Request exceeded `BREVO_API_TIMEOUT_MS` (`AbortSignal.timeout`)                                          | Check outbound HTTPS connectivity or increase `BREVO_API_TIMEOUT_MS`        |
| `network_error`         | DNS or TCP/TLS error reaching `api.brevo.com`                                                            | Inspect `errCode` in Render logs and Brevo status                           |
| `invalid_response`      | Non-JSON `2xx` body or missing `messageId`                                                               | Inspect Brevo API response status/logs                                      |

### Rate Limiting Variables & Redis Failure Behavior

- `RATE_LIMIT_FAIL_MODE`: `closed` (default, mandatory in `production`) or `memory_fallback` (allowed only in non-production).
- When `REDIS_URL` is configured (or in `production`) and Redis is unreachable or times out, rate-limited endpoints and token revocation checks **fail closed (`503 SERVICE_UNAVAILABLE`)** so rate limits cannot be bypassed.
- Bounded `InMemoryRateLimiter` is used only when `REDIS_URL` is unconfigured in `development`/`test` or `RATE_LIMIT_FAIL_MODE=memory_fallback` in non-production.
- Individual limit/window overrides: `RATE_LIMIT_REGISTER_IP_MAX`/`WINDOW_SECONDS`, `RATE_LIMIT_REGISTER_EMAIL_*`, `RATE_LIMIT_LOGIN_IP_*`, `RATE_LIMIT_LOGIN_EMAIL_*`, `RATE_LIMIT_VERIFY_OTP_IP_*`, `RATE_LIMIT_VERIFY_OTP_EMAIL_*`, `RATE_LIMIT_RESEND_OTP_IP_*`, `RATE_LIMIT_RESEND_OTP_EMAIL_*`, `RATE_LIMIT_REFRESH_IP_*`, `RATE_LIMIT_SENSITIVE_AUTH_*`, `RATE_LIMIT_SOCKET_HANDSHAKE_IP_*`, `RATE_LIMIT_SOCKET_USER_EVENT_*`, `RATE_LIMIT_SOCKET_CONNECTION_EVENT_*`, `RATE_LIMIT_ROOM_CREATE_IP_*`, `RATE_LIMIT_ROOM_CREATE_USER_*`, `RATE_LIMIT_ROOM_JOIN_IP_*`, `RATE_LIMIT_ROOM_JOIN_USER_*`, `RATE_LIMIT_POLL_CREATE_IP_*`, `RATE_LIMIT_POLL_CREATE_USER_*`, `RATE_LIMIT_POLL_MUTATION_USER_*`, `RATE_LIMIT_VOTE_SUBMIT_IP_*`, `RATE_LIMIT_VOTE_SUBMIT_USER_*`, `RATE_LIMIT_POLL_RESULTS_IP_*`, `RATE_LIMIT_CHAT_SEND_IP_*`, `RATE_LIMIT_CHAT_SEND_USER_*`, `RATE_LIMIT_CHAT_READ_IP_*`, `RATE_LIMIT_CHAT_MUTATION_USER_*`.

## Starting, Testing, and Building

- **Development server:** `npm run dev`
- **Production build:** `npm run build`
- **Production start:** `npm start`
- **Tests:** `npm run test` (uses `MockEmailProvider` / mocked `fetch` for `BrevoHttpEmailProvider`, `InMemoryRateLimiter` / mock Redis clients, and in-memory repository fakes for unit/HTTP tests, plus real Redis Lua integration tests against `TEST_REDIS_URL` or `redis://127.0.0.1:6379`, e.g. `docker run -d -p 6379:6379 redis:7-alpine`)
- **Type check / Lint / Format:** `npm run typecheck`, `npm run lint`, `npm run format:check`

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Database Design](../docs/DATABASE_DESIGN.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
- [ADR 0014 — Brevo Transactional Email HTTPS API](../docs/ADR/0014-brevo-http-api-transactional-email.md)
- [Auth Implementation Report](../docs/reports/AUTH_IMPLEMENTATION_REPORT.md)
