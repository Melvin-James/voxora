# 0011: Redis-Based Temporary Email OTP Storage

- **Status:** Accepted
- **Date:** 2026-12-31

## Context / Problem

Voxora initially stored temporary registration email OTP challenges in MongoDB (`email_otps` collection via `EmailOtpModel` and `MongooseEmailOtpRepository`, documented in [ADR 0010](./0010-email-otp-delivery-and-rate-limiting-strategy.md)). Because email OTP challenges are strictly short-lived (`600` seconds), high-churn verification artifacts rather than durable domain records:

1. Storing transient OTP state in MongoDB Atlas added unnecessary durable writes, collection/index maintenance (`email_otps`), and reliance on MongoDB's background TTL monitor (~60s sweep interval) rather than deterministic expiry.
2. Voxora already relies on **managed Upstash Redis via `node-redis`** ([ADR 0002](./0002-redis-client-node-redis.md)) for centralized rate limiting and immediate JWT revocation.
3. Moving temporary OTP challenges to Redis cleanly separates responsibilities across the stack:
   - **MongoDB Atlas:** Persistent application data (`users`, `refresh_sessions`, and upcoming domain entities).
   - **Redis (`node-redis`):** Ephemeral OTP challenges, native TTL expiry, attempt counters, resend cooldowns, rate limits, and JWT revocation.
   - **Brevo SMTP:** Transactional OTP email delivery.

## Options Considered

- **Option A — Dedicated `OtpStore` Abstraction with Atomic Single-Key Lua Scripts in Redis (Selected):**
  - Introduce an `OtpStore` contract in `backend/src/modules/auth/auth.types.ts` with `RedisOtpStore` (`node-redis`) for production/Redis-configured environments and `InMemoryOtpStore` for Redis-free unit/E2E test harnesses.
  - Store active OTP challenges in Redis Hashes under `voxora:auth:otp:<userId>` with native `600`s TTL (`PEXPIRE`) and resend/cooldown tracking under `voxora:auth:otp:meta:<userId>`.
  - Execute verification, constant-time hash comparison, attempt incrementing, immediate deletion on success or max-attempt lockout, and resend replacement atomically via single-key Redis Lua scripts.
- **Option B — Multi-Step Redis `GET` / `HSET` / `DEL` in Application Code:**
  - Rejected because non-atomic `GET -> compare -> DEL` sequences introduce race conditions under concurrent verification or resend requests (allowing double consumption, lost attempt increments, or exceeding `OTP_MAX_ATTEMPTS`).
- **Option C — Keep Temporary OTP Records in MongoDB:**
  - Rejected because ephemeral challenge state does not belong in the durable primary database when Redis is already part of the auth critical path.

## Decision

Migrate temporary email OTP storage from MongoDB (`email_otps`) to Redis (`RedisOtpStore` implementing `OtpStore`) reusing the shared `node-redis` client lifecycle (`backend/src/database/redis/redisClient.ts`), and remove the MongoDB `EmailOtpModel`, `MongooseEmailOtpRepository`, `InMemoryEmailOtpRepository`, and `email_otps` indexes entirely.

### Redis Key and Data Structure

Two single-key namespaces isolate ephemeral challenge secrets from resend-throttling metadata (keeping every Lua script single-key to avoid Redis Cluster `CROSSSLOT` errors):

1. **Active OTP Challenge — `voxora:auth:otp:<userId>` (Redis Hash, TTL = `600`s / `OTP_TTL_SECONDS`):**
   - `otpHash`: HMAC-SHA256 hex digest bound to `(purpose, normalizedEmail, otp)` using `OTP_HMAC_SECRET` (never plaintext OTP).
   - `purpose`: `'registration'`
   - `attempts`: Failed verification count (`0` initially).
   - `maxAttempts`: Configured cap (`5` by default).
   - `expiresAtMs`: Epoch millisecond deadline (explicitly checked inside Lua).
   - `createdAtMs`: Creation epoch milliseconds.
   - `challengeId`: Random UUID nonce used for compare-and-swap (CAS) rollback on email delivery failure.

2. **Resend & Cooldown Metadata — `voxora:auth:otp:meta:<userId>` (Redis Hash, TTL = `600`s / `OTP_TTL_SECONDS`):**
   - `purpose`: `'registration'`
   - `lastSentAtMs`: Timestamp of last successful/in-flight OTP dispatch (`60`s cooldown).
   - `resendCount`: Number of resends within the active window (`maxResends = 5`).
   - `maxResends`: Configured resend cap (`5` by default).
   - `expiresAtMs`: Window expiration timestamp.
   - `metaNonce`: Random UUID nonce for CAS rollback on email delivery failure.

Keeping `voxora:auth:otp:meta:<userId>` separate from `voxora:auth:otp:<userId>` guarantees that immediately deleting the challenge key upon reaching max failed attempts does **not** wipe out the `60`s resend cooldown or `maxResends` counter.

### TTL and Immediate Deletion Policy

- Every newly issued or replaced OTP challenge sets a Redis-native `PEXPIRE` of `OTP_TTL_SECONDS * 1000` (`600,000` ms = `600`s). No background cleanup cron job is used.
- **Explicit Stale-Data Rejection:** Inside Lua, `verifyAndConsume` checks `expiresAtMs <= nowMs` before accepting a challenge and immediately `DEL`s the key if expired, ensuring stale data is rejected even under unexpected Redis persistence or clock conditions.
- **Immediate Deletion Policy:**
  - **Successful verification:** `DEL`eted atomically inside `VERIFY_AND_CONSUME_LUA` upon constant-time hash match.
  - **Maximum failed attempts reached (`attempts >= maxAttempts`):** `DEL`eted immediately inside `VERIFY_AND_CONSUME_LUA`.
  - **Resend / re-registration:** `REPLACE_CHALLENGE_LUA` atomically replaces the challenge, resets `attempts = 0`, and resets the `600`s Redis TTL.
  - **Pending user deletion:** `AuthService.deletePendingUser` and registration rollback call `otpStore.invalidateForUser(userId)` to immediately delete both `voxora:auth:otp:<userId>` and `voxora:auth:otp:meta:<userId>`.

### Atomic Verification and Attempt Management

Verification executes in a single `EVAL` call (`VERIFY_AND_CONSUME_LUA`):

1. Confirm `KEYS[1]` exists and `purpose` matches.
2. Reject and delete if `expiresAtMs <= nowMs` (`EXPIRED`).
3. Reject and delete if `attempts >= maxAttempts` (`ATTEMPTS_EXCEEDED`).
4. Compare `storedHash` and `candidateOtpHash` using a constant-time byte-comparison loop in Lua.
5. On match: immediately `DEL KEYS[1]` and return `VERIFIED` (strictly single-use; concurrent verification requests observe `NOT_FOUND`).
6. On mismatch: `HINCRBY KEYS[1] attempts 1`; if `nextAttempts >= maxAttempts`, immediately `DEL KEYS[1]` and return `ATTEMPTS_EXCEEDED`; otherwise return `INVALID` with updated attempt count.

### Failure Handling and Recovery

- **Redis Unavailable (`RedisOtpStore`):** Follows Voxora's existing auth fail-closed policy (`failMode: 'closed'` in production and when `REDIS_URL` is configured). Unready clients or Redis command errors throw `503 SERVICE_UNAVAILABLE` without logging OTPs or hashes.
- **Registration Failure (Redis or Brevo SMTP):** If `issueInitialChallenge` or `sendRegistrationOtpEmail` fails for a newly created pending user, `AuthService.register` invalidates any Redis OTP keys and rolls back (`deletePendingUserById`) the pending user in MongoDB so no unusable pending account remains.
- **Resend Email Delivery Failure (Brevo SMTP):** `replaceChallengeForResend` atomically returns the prior valid challenge and resend metadata snapshots. If `sendRegistrationOtpEmail` fails, `restoreReplacedChallenge` performs CAS restoration (`challengeId` / `metaNonce` match) preserving the prior usable OTP (with remaining TTL) and avoiding leaving an unsent OTP active in Redis or penalizing the user's cooldown.
- **MongoDB Failure After Redis OTP Consumption:** Redis consumption and MongoDB user activation (`markEmailVerified` + `refresh_sessions` creation) **cannot form a single cross-database atomic transaction**. Once `verifyAndConsume` succeeds, the OTP is permanently deleted and cannot be reused:
  - If `markEmailVerified` throws a database error: `AuthService.verifyEmail` clears `voxora:auth:otp:meta:<userId>` (`clearResendState`) so the user is not blocked by the 60s cooldown, logs the activation failure safely, and returns `503 SERVICE_UNAVAILABLE` (`recoveryAction: 'resend_verification'`). Once MongoDB recovers, the user can immediately request a fresh OTP via `POST /api/v1/auth/resend-verification` and complete verification.
  - If `markEmailVerified` succeeds (`emailVerified = true`) and `refreshSessionRepository.create` fails: `verifyEmail` returns `503 SERVICE_UNAVAILABLE` (`recoveryAction: 'login', emailVerified: true`) so the already-verified user can sign in via `POST /api/v1/auth/login` once MongoDB recovers (and cannot replay the OTP).

## Consequences and Trade-offs

- **Pros:** Eliminates transient OTP documents and TTL index maintenance from MongoDB; guarantees atomic single-use OTP consumption and race-free attempt counting via Redis Lua; deterministic `600`s native expiry; preserves existing HTTP contracts, frontend flows, and cryptographic strength.
- **Cons / Trade-offs:** Redis availability is now required for OTP issuance, verification, and resend in production (failing closed with `503` during a Redis outage); cross-database coordination between Redis OTP consumption and MongoDB user activation relies on explicit non-transactional recovery (`503` + immediate resend or login) rather than two-phase commit.
- **Cutover:** Existing temporary records in MongoDB `email_otps` are invalidated upon cutover without data migration; affected pending users can immediately request a new verification OTP via `POST /api/v1/auth/resend-verification`.
