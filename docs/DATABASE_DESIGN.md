# Voxora Database Design

This document establishes the data-architecture boundaries, MongoDB schemas/indexes, and Redis key patterns for **Voxora**.

For full persistence requirements and voting durability rules, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## MongoDB Responsibility & Established Access Layer

**MongoDB Atlas** serves as the durable system of record, accessed via **Mongoose** ([ADR 0001](./ADR/0001-mongodb-access-layer-mongoose.md)).

- **Bootstrap Module:** `backend/src/database/mongodb/mongooseClient.ts`
  - Encapsulates `connectMongoDB`, `disconnectMongoDB`, and `getMongoHealthStatus`, setting `strictQuery: true` and failing startup clearly when a required MongoDB connection fails.

## Redis Responsibility & Established Access Layer

A **managed Redis-compatible service (Upstash Redis)** handles centralized rate limiting, immediate JWT access-token revocation, and planned atomic vote/presence state via **`node-redis`** ([ADR 0002](./ADR/0002-redis-client-node-redis.md)) and **BullMQ** ([ADR 0003](./ADR/0003-background-job-processing-bullmq.md)).

- **Bootstrap Modules:**
  - `backend/src/database/redis/redisClient.ts` — Manages `node-redis` (`createClient` with `rediss://` TLS and reconnect strategy), lifecycle logging, graceful `quit()`, and `getRedisHealthStatus`.
  - `backend/src/infrastructure/queue/bullmq.ts` — Configures `RedisConnection.clientFactory` with `createNodeRedisClient`.

> **Correctness constraint:** Vote persistence must **not** be implemented as a naive `GET`, MongoDB write, and `DEL` sequence. See [ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md).

---

## Implemented Authentication Collections & Schemas

All Mongoose models are encapsulated behind repository contracts (`UserRepository`, `EmailOtpRepository`, `RefreshSessionRepository`) in `backend/src/modules/auth/repositories/` so services never execute raw Mongoose queries and API responses never expose Mongoose documents.

### 1. `users` (`backend/src/modules/auth/models/user.model.ts`)

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `email` | `String` | Required, trimmed |
| `normalizedEmail` | `String` | Required, trimmed, lowercase, **unique index** |
| `displayName` | `String` | Required, trimmed, 2–50 chars |
| `passwordHash` | `String` | Required, Argon2id hash, `select: false` |
| `emailVerified` | `Boolean` | Required, default `false` |
| `emailVerifiedAt` | `Date \| null` | Timestamp of successful OTP verification |
| `status` | `String` | Enum `'pending_verification' \| 'active' \| 'suspended'` |
| `createdAt`, `updatedAt` | `Date` | Mongoose `timestamps: true` |

- **Indexes:** `{ normalizedEmail: 1 }` (`unique: true`).

### 2. `email_otps` (`backend/src/modules/auth/models/emailOtp.model.ts`)

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `userId` | `ObjectId` | Ref `User`, required, indexed |
| `normalizedEmail` | `String` | Required, lowercase, trimmed |
| `purpose` | `String` | Enum `'registration'`, required |
| `otpHash` | `String` | Required; HMAC-SHA256 bound to `(purpose, normalizedEmail, otp)` — never plaintext |
| `expiresAt` | `Date` | Required (explicitly enforced in verification queries) |
| `attempts` | `Number` | Required, default `0`, `min: 0` |
| `maxAttempts` | `Number` | Required, default `5` |
| `resendCount` | `Number` | Required, default `0` |
| `maxResends` | `Number` | Required, default `5` |
| `lastSentAt` | `Date` | Required; enforces resend cooldown |
| `consumedAt` | `Date \| null` | Default `null`; atomically set on consumption |
| `createdAt`, `updatedAt` | `Date` | Mongoose `timestamps: true` |

- **Indexes:**
  - `{ normalizedEmail: 1, purpose: 1 }` with `unique: true` and `partialFilterExpression: { consumedAt: null }` — enforces at most one active unconsumed OTP challenge per email & purpose; resending atomically updates this active challenge, superseding the prior `otpHash` and resetting `attempts = 0`.
  - `{ normalizedEmail: 1, purpose: 1, createdAt: -1 }` — supports latest-challenge cooldown checks.
  - `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) — background cleanup only (never relied upon as the sole expiry check).

### 3. `refresh_sessions` (`backend/src/modules/auth/models/refreshSession.model.ts`)

| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `userId` | `ObjectId` | Ref `User`, required, indexed |
| `familyId` | `String` | Required, indexed; groups rotated tokens in a session lineage |
| `tokenHash` | `String` | Required, **unique index**; HMAC-SHA256 of opaque refresh token |
| `expiresAt` | `Date` | Required (checked explicitly during refresh) |
| `lastUsedAt` | `Date` | Required |
| `revokedAt` | `Date \| null` | Default `null` |
| `revokedReason` | `String \| null` | `'rotated' \| 'logout' \| 'logout_all' \| 'reuse_detected' \| 'concurrent_reuse_detected' \| 'expired' \| 'account_inactive'` |
| `replacedBySessionId` | `ObjectId \| null` | Linked successor session ID on rotation |
| `userAgent` | `String \| null` | Request metadata |
| `ipAddress` | `String \| null` | Request metadata |
| `createdAt`, `updatedAt` | `Date` | Mongoose `timestamps: true` |

- **Indexes:**
  - `{ tokenHash: 1 }` (`unique: true`)
  - `{ familyId: 1 }`
  - `{ userId: 1, revokedAt: 1 }` — optimizes `logout-all` revocations
  - `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) — background cleanup only

### 4. Redis Key Patterns (Authentication & Rate Limiting)

| Key Pattern | Value / Purpose | TTL |
| --- | --- | --- |
| `rl:{scope}:{identifier}` | Atomic Lua request counter (`INCR` + `PEXPIRE`) | Configured window (e.g. `10s`–`900s`) |
| `rl:socket:handshake:ip:{ip}` | WebSocket handshake IP counter | `60s` default |
| `rl:socket:user:{userId}` | Per-user WebSocket event counter across connections | `10s` default |
| `rl:socket:conn:{socketId}` | Per-socket WebSocket event counter | `10s` default |
| `auth:revoked:jti:{jti}` | `'1'` — blacklisted access token `jti` on `logout` / `logout-all` | Remaining access-token TTL |
| `auth:revoked:user:{userId}` | Epoch ms cutoff timestamp from `logout-all` | `JWT_ACCESS_TTL_SECONDS` (`900s` default) |

## Planned Future Collections

- `rooms`, `room_members`, `polls`, `votes`, `messages`, `notification_preferences`, and optional `audit_logs` remain pending their respective feature branches.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [ADR 0008 — Cross-Origin Auth & CSRF](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md)
- [ADR 0010 — Email OTP Delivery & Rate Limiting](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)
