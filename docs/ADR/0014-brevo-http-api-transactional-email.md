# 0014: Brevo Transactional Email HTTPS API Integration

- **Status:** Accepted
- **Date:** 2027-01-01

## Context / Problem

Voxora initially implemented transactional OTP email delivery via `BrevoSmtpEmailProvider` using `nodemailer` over Brevo's SMTP relay (`smtp-relay.brevo.com:587`, `STARTTLS`) per [ADR 0010](./0010-email-otp-delivery-and-rate-limiting-strategy.md).

In production on **Render Free**, registration, OTP resend, and password-reset email dispatches failed with:

- `Error: Connection timeout` (`ETIMEDOUT`) inside `BrevoSmtpEmailProvider.dispatchOtpEmail`
- `POST /api/v1/auth/register` returning `HTTP 503` (`EMAIL_DELIVERY_FAILED`)

Render Free restricts outbound SMTP traffic on ports `25`, `465`, and `587`. Outbound HTTPS traffic on port `443` is permitted.

## Options Considered

- **Option A — `BrevoHttpEmailProvider` using Node.js Native `fetch` against Brevo Transactional Email API v3 (Selected):**
  - Implement `EmailProvider` using `POST https://api.brevo.com/v3/smtp/email` over HTTPS (`443`) authenticated with the `api-key` header (`BREVO_API_KEY`).
  - Use Node.js 22 native `fetch` with `AbortSignal.timeout(requestTimeoutMs)` (zero new HTTP client dependencies) and preserve the existing `EmailProvider` interface, `otpEmailTemplate.ts` templates, `EmailProviderError` (`503 EMAIL_DELIVERY_FAILED`), and `AuthService` / Redis OTP logic unchanged.
  - Remove `BrevoSmtpEmailProvider`, `nodemailer`, and obsolete `SMTP_*` environment variables so production and development cannot accidentally rely on SMTP.
- **Option B — Retain Dual SMTP + HTTP Transports with Runtime Fallback:**
  - Rejected because maintaining two email transport paths adds configuration complexity, keeps `nodemailer` and `SMTP_*` surface area alive, and creates risk of silent fallback to blocked SMTP connections in production.
- **Option C — Third-Party HTTP Client or Brevo SDK Package:**
  - Rejected because Node.js `>=22.12.0` already provides standard `fetch` and `AbortSignal.timeout`, keeping dependency footprint minimal and error sanitization straightforward.

## Decision

1. **Replace SMTP Transport with Brevo HTTPS API (`BrevoHttpEmailProvider`):**
   - Implement `BrevoHttpEmailProvider` in `backend/src/infrastructure/email/brevoHttpEmailProvider.ts` targeting `https://api.brevo.com/v3/smtp/email` via `POST` with `Content-Type: application/json` and `api-key: <BREVO_API_KEY>`.
   - Enforce HTTPS-only endpoints, configure timeout via `AbortSignal.timeout` (`BREVO_API_TIMEOUT_MS`, default `10000`ms), and avoid automatic retries that could duplicate OTP emails.
   - Support sender (`EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`), recipient email and optional display name, subject, `htmlContent`, and `textContent` using existing `otpEmailTemplate.ts`.
2. **Environment Configuration & Fail-Fast Validation:**
   - Replace `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_CONNECTION_TIMEOUT_MS`, and `SMTP_SOCKET_TIMEOUT_MS` in `backend/src/config/env.ts` with `BREVO_API_KEY` (required in `development` and `production`; optional all-or-nothing group in `test`), `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`, and optional `BREVO_API_TIMEOUT_MS`.
   - Refuse silent fallback to `MockEmailProvider` or SMTP when `NODE_ENV` is `development` or `production`.
3. **Structured Error Classification & Redacted Logging:**
   - Categorize failures into `invalid_configuration`, `authentication_failed` (`401`/`403`), `bad_request` (`4xx`), `rate_limited` (`429`), `provider_error` (`5xx`), `network_error`, `timeout`, and `invalid_response`.
   - Map all delivery failures to `EmailProviderError` (`503 EMAIL_DELIVERY_FAILED`) without exposing `BREVO_API_KEY`, OTPs, email contents, or raw Brevo error payloads to clients or logs.
4. **Cleanup:**
   - Remove `brevoSmtpEmailProvider.ts`, `nodemailer`, and `@types/nodemailer` once all references are migrated.

## Consequences

- **Pros:** Eliminates outbound SMTP port restrictions on Render Free, removes `nodemailer` dependency overhead, keeps all authentication/OTP security properties intact, and simplifies Render environment configuration (`BREVO_API_KEY`, `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS`).
- **Cons / Trade-offs:** Requires configuring a Brevo v3 **API key** (`BREVO_API_KEY`) rather than an SMTP key in Render and local `.env` files; local and production environments depend on outbound HTTPS reachability to `api.brevo.com`.
- **Supersedes:** Transactional email transport portion of [ADR 0010](./0010-email-otp-delivery-and-rate-limiting-strategy.md) (`Nodemailer + Brevo SMTP Relay`). Redis-backed rate limiting in ADR 0010 remains unchanged and accepted.
