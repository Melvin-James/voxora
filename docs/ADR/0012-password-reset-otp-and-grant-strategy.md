# 0012: Password Reset OTP Isolation and Single-Use Redis Grant Strategy

- **Status:** Accepted
- **Date:** 2026-12-31

## Context / Problem

Voxora requires a complete forgot-password and password-reset workflow built atop the existing Redis-backed email OTP architecture ([ADR 0011](./0011-redis-temporary-email-otp-storage.md)) and Brevo SMTP transactional email provider ([ADR 0010](./0010-email-otp-delivery-and-rate-limiting-strategy.md)). Two architectural problems must be solved without duplicating OTP infrastructure or weakening security:

1. **Purpose Isolation:** Registration verification OTPs and password-reset OTPs must never verify or overwrite one another, and their attempt counters, cooldowns, and resend limits must stay independent.
2. **Post-OTP Authorization & Session Revocation:** After a password-reset OTP is verified and immediately deleted, the client needs a short-lived authorization token to submit the new password without automatically authenticating a user session or persisting credentials in browser storage, and all pre-existing sessions must be revoked upon password update.

## Options Considered

- **Option A — Purpose-Isolated `OtpStore` (`password_reset`) + Single-Use Hashed Redis Grant (`PasswordResetGrantStore`) (Selected):**
  - Extend `OtpPurpose` with `'password_reset'` while keeping `'registration'` keys unchanged (`voxora:auth:otp:<userId>`) and placing password-reset keys under `voxora:auth:otp:password_reset:<userId>` and `voxora:auth:otp:meta:password_reset:<userId>`.
  - Issue a `256`-bit CSPRNG opaque `resetToken` upon successful OTP verification, return it once to the caller (held only in frontend component memory), and store only its SHA-256 hash in Redis under `voxora:auth:password-reset:grant:<userId>` (`300s` TTL) consumed atomically via Lua.
- **Option B — Short-Lived Signed JWT for Password Reset:**
  - Rejected because stateless JWTs cannot enforce strict single-use consumption (`DEL` on use) or one-active-grant-per-user semantics without separate Redis revocation tracking.

## Decision

Adopt **Option A**:

1. **Purpose-Isolated OTP Reuse:** Reuse `OtpStore`, `RedisOtpStore`, `InMemoryOtpStore`, and `OtpService` (whose HMAC-SHA256 input already binds `(purpose, normalizedEmail, otp)`) with `OtpPurpose = 'registration' | 'password_reset'`.
2. **Single-Use Reset Grant (`PasswordResetGrantStore`):**
   - Generate `32` random bytes (`base64url`), return the raw `resetToken` once from `POST /api/v1/auth/verify-password-reset-otp`, and store only its SHA-256 hex digest at `voxora:auth:password-reset:grant:<userId>` with `300s` Redis TTL (`PEXPIRE`).
   - Issuing a new grant overwrites any prior grant for that user; consumption runs in a single atomic Lua script (`CONSUME_GRANT_LUA`) with constant-time hash comparison and immediate `DEL`, failing closed (`503 SERVICE_UNAVAILABLE`) if Redis is unavailable.
3. **Password Update, Authentication Versioning & Session Revocation Ordering:**
   - Normalize/validate email and resolve the active, verified user -> atomically consume the `resetToken` grant **before** performing expensive Argon2id hashing -> compute the Argon2id `passwordHash` -> perform a single atomic guarded MongoDB update (`{ _id, emailVerified: true, status: 'active' }`) setting `passwordHash` and `$inc` incrementing `authVersion` by `1` (legacy users missing `authVersion` are treated as `0`) -> clear remaining `password_reset` OTP/grant state -> run defense-in-depth revocation across MongoDB `refresh_sessions` (`revokeAllForUser`) and Redis access tokens (`revokeUserTokensBefore`).
   - Require a fresh login after reset (never auto-create a session).
   - **Race-condition safety:** Login binds issued refresh sessions and access tokens to the exact user snapshot whose password hash was verified (so a slow `verifyPassword` overlapping a password reset only emits stale-version credentials that fail verification). Refresh checks authoritative `authVersion` before and after rotation and preserves `existingSession.authVersion` across rotation, so even an overlapping in-flight refresh that writes after cleanup produces only an unusable outdated session and JWT.
4. **Failure & Recovery Behavior:**
   - **Redis unavailable (before update):** Fails closed (`503`) before password update or `authVersion` mutation.
   - **OTP verified but grant creation fails:** Consumed OTP cannot be replayed; `password_reset` cooldown is cleared and `503` guides immediate resend recovery.
   - **Grant consumed but MongoDB `updatePasswordHash` fails:** Consumed grant remains deleted (never restored for replay), `password_reset` cooldown is cleared, and `503` instructs restarting reset.
   - **Atomic `authVersion` update succeeds, defense-in-depth cleanup fails:** Because `authVersion` has already incremented atomically with `passwordHash`, all pre-existing access tokens (via `TokenService.verifyAccessToken` on both HTTP and Socket.IO) and refresh sessions (via `AuthService.refresh`) fail verification immediately. Cleanup errors on Redis/MongoDB revocation are logged at `error` level for operational visibility while `200 OK` (`{ reset: true }`) is returned accurately without claiming old sessions remain usable.

## Consequences and Trade-offs

- **Pros:** Reuses existing Redis Lua OTP machinery without duplication, enforces strict single-use password-reset authorization, isolates registration vs recovery challenges, and guarantees immediate credential invalidation across access tokens, refresh sessions, HTTP, and Socket.IO upon password change—even under concurrent login/refresh races or transient post-reset cleanup failures.
- **Cons / Trade-offs:** Requires Redis availability during password-reset requests, verification, and completion (`503` fail-closed on Redis outage), and adds an authoritative `authVersion` lookup on access-token verification so stale JWTs fail closed cleanly.
