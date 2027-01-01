# 0010: Email OTP Delivery (Nodemailer + Brevo) and Redis-Backed Auth Rate Limiting

- **Status:** Accepted (Rate Limiting); Transactional Email Transport superseded by [ADR 0014](./0014-brevo-http-api-transactional-email.md)
- **Date:** 2026-12-30

> **Update Note (2027-01-01):** Transactional email transport was migrated from Nodemailer + Brevo SMTP relay to Brevo's Transactional Email HTTPS API (`BrevoHttpEmailProvider`) per [ADR 0014](./0014-brevo-http-api-transactional-email.md) because Render Free blocks outbound SMTP ports (`25`, `465`, `587`). All OTP cryptographic/storage guarantees and Redis-backed rate-limiting decisions in this ADR remain unchanged and accepted.

## Context / Problem

Voxora requires mandatory email ownership verification via OTP during user registration and comprehensive rate limiting across authentication HTTP endpoints and Socket.IO connections/events (`docs/PROJECT_SPECIFICATION.md` Sections 8.4, 9.1, and 12.6). Specifically:

1. Registration must never establish an authenticated session until email ownership is verified via an OTP sent to the user's email address.
2. Production transactional email must use **Nodemailer** over **Brevo SMTP relay** (`smtp-relay.brevo.com:587`, `STARTTLS`) with a verified sender (`Voxora <anti26886@gmail.com>`), while keeping automated tests isolated via a mock email provider.
3. Sensitive endpoints and Socket.IO connections/events must be protected by centralized **Upstash Redis**-backed rate limits using the project's standardized `node-redis` infrastructure (`ADR 0002`), with deliberate failure handling.

## Options Considered

### Transactional Email Delivery
- **Option A — Nodemailer + Brevo SMTP Relay behind an `EmailProvider` Abstraction (Selected):**
  - Business services depend on a focused `EmailProvider` interface (`sendRegistrationOtpEmail`), decoupling OTP orchestration from transport details.
  - Production/development uses `BrevoSmtpEmailProvider` with centralized Nodemailer transport initialization (`smtp-relay.brevo.com`, port `587`, `STARTTLS`, timeouts, SMTP login & SMTP key—never Gmail SMTP or Brevo API keys as SMTP passwords).
  - Automated tests inject `MockEmailProvider` to assert delivery payloads, failure handling, and zero OTP leakage without external SMTP network traffic.
- **Option B — Direct Brevo HTTP SDK or Direct Nodemailer Calls in Auth Services:**
  - Rejected because coupling business logic directly to a transport vendor violates Dependency Inversion (Section 12.4) and complicates failure-mode testing.

### Rate Limiting
- **Option A — Centralized Atomic Lua-Script Rate Limiter on `node-redis` (Selected):**
  - Executes atomic `INCR` + conditional `PEXPIRE`/`PTTL` in a single Lua `EVAL` round-trip over the existing `node-redis` client (works identically on Upstash `rediss://` without introducing redundant Redis client libraries).
  - Supports dual IP + normalized-email keys, configurable limits/TTLs, HTTP `429` + `Retry-After` responses, and Socket.IO handshake + per-user + per-socket limits.
- **Option B — Third-Party Express Rate-Limit Store Adapters or Process-Local Memory Maps:**
  - Extra wrappers add unnecessary adapter risk with `node-redis` v6, while process-local memory maps fail across restarts and violate production Redis requirements.

## Decision

1. **Email Provider Abstraction & Brevo SMTP:**
   - Implement `EmailProvider` in `backend/src/infrastructure/email/` with `BrevoSmtpEmailProvider` (Nodemailer STARTTLS on port `587`, connection & socket timeouts) and `MockEmailProvider` for tests.
   - Render professional Voxora HTML and plain-text OTP verification templates (`Voxora <anti26886@gmail.com>`).
   - Validate `SMTP_HOST` (explicitly rejecting Gmail SMTP hosts), `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM_NAME`, and `EMAIL_FROM_ADDRESS` at startup (required in `development` and `production`; optional/mocked in `test`).
   - Never persist plaintext OTPs, never log OTPs or SMTP credentials, never expose OTPs in API responses, and fail registration/resend explicitly (`503 EMAIL_DELIVERY_FAILED`) if SMTP delivery fails—cleaning up newly created unverified pending state so failed delivery is never reported as success.

2. **OTP Security & Atomic Verification:**
   - Generate 6-digit numeric OTPs via `crypto.randomInt(0, 1_000_000)` with a 10-minute TTL (`600s`), stored only as an HMAC-SHA256 hash (`OTP_HMAC_SECRET`) bound to `(normalizedEmail, purpose, otp)`.
   - Enforce max 5 verification attempts and a 60-second resend cooldown (max 5 resends per registration window) atomically to prevent concurrent race conditions, reuse, or stale-OTP validity after resends.
   - *Storage update ([ADR 0011](./0011-redis-temporary-email-otp-storage.md)):* Ephemeral OTP challenge storage and atomic Lua verification/attempt tracking were subsequently migrated from MongoDB (`email_otps`) to Redis (`OtpStore` / `RedisOtpStore`) while preserving all OTP cryptographic and policy rules above.

3. **Centralized Redis Rate Limiting & Failure Policy:**
   - Implement `RateLimiter` / `RedisRateLimiter` in `backend/src/infrastructure/rateLimit/` using an atomic Lua script over `node-redis`.
   - Enforce IP and normalized-email limits on registration, login, OTP verification, OTP resend, refresh, logout/CSRF/me endpoints, plus Socket.IO handshake (per-IP), per-user, and per-socket limits.
   - **Deliberate Failure Behavior:**
     - When Redis is configured (mandatory in `production`, active in `development`/`test` when `REDIS_URL` is set) and a Redis command fails or times out, rate-limited endpoints **fail closed (`503 SERVICE_UNAVAILABLE`)** by default (`RATE_LIMIT_FAIL_MODE=closed`) so attackers cannot bypass protections during a Redis outage.
     - An explicit bounded in-memory rate-limit store is used **only** when `REDIS_URL` is intentionally unconfigured in `development` or `test` (or when `RATE_LIMIT_FAIL_MODE=memory_fallback` is explicitly configured in non-production environments), never silently bypassing rate limits in production.

## Consequences

- **Pros:** Clean SOLID boundary for email and rate limiting, zero redundant Redis clients against Upstash, atomic race-free OTP and rate-limit enforcement, and deterministic testability.
- **Cons / Trade-offs:** Fail-closed Redis rate limiting in production means an Upstash outage pauses sensitive auth operations (`503`) rather than allowing unprotected brute-force/OTP traffic; Brevo SMTP delivery requires valid verified sender status (`anti26886@gmail.com`) in Brevo's dashboard before live emails succeed.
