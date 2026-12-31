# Voxora Database Design

This document establishes the data-architecture boundaries, MongoDB schemas/indexes, and Redis key patterns for **Voxora**.

For full persistence requirements and voting durability rules, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## MongoDB Responsibility & Established Access Layer

**MongoDB Atlas** serves as the durable system of record, accessed via **Mongoose** ([ADR 0001](./ADR/0001-mongodb-access-layer-mongoose.md)).

- **Bootstrap Module:** `backend/src/database/mongodb/mongooseClient.ts`
  - Encapsulates `connectMongoDB`, `disconnectMongoDB`, and `getMongoHealthStatus`, setting `strictQuery: true` and failing startup clearly when a required MongoDB connection fails.

## Redis Responsibility & Established Access Layer

A **managed Redis-compatible service (Upstash Redis)** handles centralized rate limiting, immediate JWT access-token revocation, temporary email OTP challenges and resend metadata ([ADR 0011](./ADR/0011-redis-temporary-email-otp-storage.md)), and planned atomic vote/presence state via **`node-redis`** ([ADR 0002](./ADR/0002-redis-client-node-redis.md)) and **BullMQ** ([ADR 0003](./ADR/0003-background-job-processing-bullmq.md)).

- **Bootstrap Modules:**
  - `backend/src/database/redis/redisClient.ts` — Manages `node-redis` (`createClient` with `rediss://` TLS and reconnect strategy), lifecycle logging, graceful `quit()`, and `getRedisHealthStatus`.
  - `backend/src/infrastructure/queue/bullmq.ts` — Configures `RedisConnection.clientFactory` with `createNodeRedisClient`.

> **Correctness constraint:** Vote persistence must **not** be implemented as a naive `GET`, MongoDB write, and `DEL` sequence. See [ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md).

---

## Implemented Authentication Collections & Schemas

All durable Mongoose models are encapsulated behind repository contracts (`UserRepository`, `RefreshSessionRepository`) in `backend/src/modules/auth/repositories/` so services never execute raw Mongoose queries and API responses never expose Mongoose documents. Ephemeral email OTP challenges are stored in Redis via `OtpStore` / `RedisOtpStore` (`backend/src/modules/auth/services/redisOtpStore.ts`), **not** in MongoDB.

### 1. `users` (`backend/src/modules/auth/models/user.model.ts`)

| Field                    | Type           | Constraints / Notes                                                                                                                                                                |
| ------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`                    | `ObjectId`     | Primary key                                                                                                                                                                        |
| `email`                  | `String`       | Required, trimmed                                                                                                                                                                  |
| `normalizedEmail`        | `String`       | Required, trimmed, lowercase, **unique index**                                                                                                                                     |
| `displayName`            | `String`       | Required, trimmed, 2–50 chars                                                                                                                                                      |
| `passwordHash`           | `String`       | Required, Argon2id hash, `select: false`                                                                                                                                           |
| `emailVerified`          | `Boolean`      | Required, default `false`                                                                                                                                                          |
| `emailVerifiedAt`        | `Date \| null` | Timestamp of successful OTP verification                                                                                                                                           |
| `status`                 | `String`       | Enum `'pending_verification' \| 'active' \| 'suspended'`                                                                                                                           |
| `authVersion`            | `Number`       | Required, non-negative integer, default `0`; incremented atomically (`$inc`) on password reset (legacy documents omitting this field are treated as `0`; omitted from public DTOs) |
| `createdAt`, `updatedAt` | `Date`         | Mongoose `timestamps: true`                                                                                                                                                        |

- **Indexes:** `{ normalizedEmail: 1 }` (`unique: true`).

### 2. `refresh_sessions` (`backend/src/modules/auth/models/refreshSession.model.ts`)

| Field                    | Type               | Constraints / Notes                                                                                                                                                          |
| ------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`                    | `ObjectId`         | Primary key                                                                                                                                                                  |
| `userId`                 | `ObjectId`         | Ref `User`, required, indexed                                                                                                                                                |
| `familyId`               | `String`           | Required, indexed; groups rotated tokens in a session lineage                                                                                                                |
| `tokenHash`              | `String`           | Required, **unique index**; HMAC-SHA256 of opaque refresh token                                                                                                              |
| `authVersion`            | `Number`           | Required, non-negative integer, default `0`; copied from verified user snapshot at issuance and preserved across rotation                                                    |
| `expiresAt`              | `Date`             | Required (checked explicitly during refresh)                                                                                                                                 |
| `lastUsedAt`             | `Date`             | Required                                                                                                                                                                     |
| `revokedAt`              | `Date \| null`     | Default `null`                                                                                                                                                               |
| `revokedReason`          | `String \| null`   | `'rotated' \| 'logout' \| 'logout_all' \| 'password_reset' \| 'auth_version_mismatch' \| 'reuse_detected' \| 'concurrent_reuse_detected' \| 'expired' \| 'account_inactive'` |
| `replacedBySessionId`    | `ObjectId \| null` | Linked successor session ID on rotation                                                                                                                                      |
| `userAgent`              | `String \| null`   | Request metadata                                                                                                                                                             |
| `ipAddress`              | `String \| null`   | Request metadata                                                                                                                                                             |
| `createdAt`, `updatedAt` | `Date`             | Mongoose `timestamps: true`                                                                                                                                                  |

- **Indexes:**
  - `{ tokenHash: 1 }` (`unique: true`)
  - `{ familyId: 1 }`
  - `{ userId: 1, revokedAt: 1 }` — optimizes `logout-all` revocations
  - `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) — background cleanup only

### 3. Redis Key Patterns (Authentication, OTP & Rate Limiting)

| Key Pattern                                    | Value / Purpose                                                                                                                                                                              | TTL                                                                                                       |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `voxora:auth:otp:{userId}`                     | Redis Hash for `registration` OTP (`otpHash`, `purpose`, `attempts`, `maxAttempts`, `expiresAtMs`, `createdAtMs`, `challengeId`); verified/deleted atomically via Lua                        | `OTP_TTL_SECONDS` (`600s` default); deleted immediately on verify, max attempts, or pending user deletion |
| `voxora:auth:otp:meta:{userId}`                | Redis Hash for `registration` resend metadata (`purpose`, `lastSentAtMs`, `resendCount`, `maxResends`, `expiresAtMs`, `metaNonce`)                                                           | `OTP_TTL_SECONDS` (`600s` default); deleted on verification or pending user deletion                      |
| `voxora:auth:otp:password_reset:{userId}`      | Redis Hash for isolated `password_reset` OTP challenge; verified/deleted atomically via Lua                                                                                                  | `OTP_TTL_SECONDS` (`600s` default); deleted immediately on verify, max attempts, or reset completion      |
| `voxora:auth:otp:meta:password_reset:{userId}` | Redis Hash for isolated `password_reset` resend cooldown & count metadata                                                                                                                    | `OTP_TTL_SECONDS` (`600s` default); deleted on reset completion                                           |
| `voxora:auth:password-reset:grant:{userId}`    | Redis Hash (`tokenHash` SHA-256 of 32-byte opaque `resetToken`, `expiresAtMs`, `createdAtMs`); single active grant per user, consumed/deleted atomically via Lua                             | `300s` (`5m`); deleted immediately upon consumption                                                       |
| `rl:{scope}:{identifier}`                      | Atomic Lua request counter (`INCR` + `PEXPIRE`)                                                                                                                                              | Configured window (e.g. `10s`–`900s`)                                                                     |
| `rl:socket:handshake:ip:{ip}`                  | WebSocket handshake IP counter                                                                                                                                                               | `60s` default                                                                                             |
| `rl:socket:user:{userId}`                      | Per-user WebSocket event counter across connections                                                                                                                                          | `10s` default                                                                                             |
| `rl:socket:conn:{socketId}`                    | Per-socket WebSocket event counter                                                                                                                                                           | `10s` default                                                                                             |
| `auth:revoked:jti:{jti}`                       | `'1'` — blacklisted access token `jti` on `logout` / `logout-all`                                                                                                                            | Remaining access-token TTL                                                                                |
| `auth:revoked:user:{userId}`                   | Epoch ms cutoff timestamp from `logout-all`                                                                                                                                                  | `JWT_ACCESS_TTL_SECONDS` (`900s` default)                                                                 |
| `voxora:poll:{pollId}:results`                 | Bounded Hash projection of live/closed poll aggregates (`watermark`, `status`, `total`, `opt:<optionId>`); updated atomically via contiguous-sequence Lua scripts (zero per-voter ID sets)   | `604800s` (7d) active / `86400s` (24h) closed                                                             |
| `voxora:room:{roomId}:presence:sockets`        | Ephemeral Redis Hash mapping `socketId -> { userId, displayName }` for multi-tab room online presence (`HDEL` on leave/disconnecting, atomic Lua cleanup on user eviction)                   | `3600s` safety TTL; deleted immediately when room empties                                                 |
| `voxora:room:{roomId}:typing:exp` & `:users`   | Co-located ZSET (`userId:socketId` -> expiry ms) + Hash (`userId:socketId` -> JSON `{ userId, displayName, lastBroadcastAtMs }`) for atomic Lua typing throttle (`1500ms`) & `5000ms` expiry | `10000ms` safety TTL; deleted immediately when room typing empties                                        |

## Implemented Room Management Collections & Schemas

Room and membership state live in two separate Mongoose collections behind `RoomRepository` (`backend/src/modules/rooms/repositories/`). Multi-document consistency for room creation, joining, and owner-empty-room deletion uses MongoDB Atlas replica-set ACID transactions via `runInMongoTransaction` ([ADR 0013](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md)).

### 4. `rooms` (`backend/src/modules/rooms/models/room.model.ts`)

| Field                    | Type       | Constraints / Notes                                                                               |
| ------------------------ | ---------- | ------------------------------------------------------------------------------------------------- |
| `_id`                    | `ObjectId` | Primary key                                                                                       |
| `name`                   | `String`   | Required, trimmed, 2–80 chars                                                                     |
| `description`            | `String`   | Optional, trimmed, max 400 chars, default `null`                                                  |
| `code`                   | `String`   | Required, trimmed, uppercase (`VX-XXXXXX`), **unique index**                                      |
| `ownerId`                | `ObjectId` | Ref `User`, required, indexed                                                                     |
| `memberCount`            | `Number`   | Required, default `1`, min `0`; maintained transactionally for $O(1)$ counts & write-skew locking |
| `createdAt`, `updatedAt` | `Date`     | Mongoose `timestamps: true`                                                                       |

- **Indexes:**
  - `{ code: 1 }` (`unique: true`) — unique room-code lookup (`POST /api/v1/rooms/join`) and CSPRNG collision enforcement
  - `{ ownerId: 1 }` — supports owner lookup queries

### 5. `room_members` (`backend/src/modules/rooms/models/roomMember.model.ts`)

| Field      | Type       | Constraints / Notes                     |
| ---------- | ---------- | --------------------------------------- |
| `_id`      | `ObjectId` | Primary key                             |
| `roomId`   | `ObjectId` | Ref `Room`, required                    |
| `userId`   | `ObjectId` | Ref `User`, required                    |
| `role`     | `String`   | Enum `'owner' \| 'member'`, required    |
| `joinedAt` | `Date`     | Required, server-generated (`Date.now`) |

- **Indexes:**
  - `{ roomId: 1, userId: 1 }` (`unique: true`) — enforces single membership per user per room and serves `GET /api/v1/rooms/:roomId`, leave checks, and room-prefix counts without a redundant `{ roomId: 1 }` index
  - `{ userId: 1, joinedAt: -1 }` — covers the My Rooms aggregation (`$match: { userId }` -> `$sort: { joinedAt: -1 }`) via index order without in-memory sorting or redundant `{ userId: 1 }` index

## Implemented Poll Management Collection & Schema

### 6. `polls` (`backend/src/modules/polls/models/poll.model.ts`)

| Field                    | Type                                     | Constraints / Notes                                                                                                                                                                 |
| ------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`                    | `ObjectId`                               | Primary key                                                                                                                                                                         |
| `roomId`                 | `ObjectId`                               | Ref `Room`, required                                                                                                                                                                |
| `createdBy`              | `ObjectId`                               | Ref `User`, required                                                                                                                                                                |
| `question`               | `String`                                 | Required, trimmed, 1–200 chars                                                                                                                                                      |
| `options`                | `Array<{ _id: ObjectId, text: String }>` | Bounded 2–10 embedded subdocuments (`text` trimmed 1–100 chars, case-insensitively unique at validation time); preserves retained option `ObjectId`s across draft edits             |
| `status`                 | `String`                                 | Enum `'draft' \| 'active' \| 'closed'`, required, default `'draft'`                                                                                                                 |
| `publishedAt`            | `Date \| null`                           | Default `null`; stamped atomically on `draft -> active` publish                                                                                                                     |
| `closedAt`               | `Date \| null`                           | Default `null`; stamped atomically on `active -> closed` close                                                                                                                      |
| `eventSequence`          | `Number`                                 | Required, integer `>= 0`, default `0`; legacy missing values treated as `0`. Monotonic mutation sequence: draft `0`, publish `-> 1`, vote `+1`, close `+1` inside ACID transactions |
| `createdAt`, `updatedAt` | `Date`                                   | Mongoose `timestamps: true`                                                                                                                                                         |

- **Indexes & Query Patterns:**
  - `{ roomId: 1, createdAt: -1, _id: -1 }` — covers unfiltered room poll listing (`GET /api/v1/rooms/:roomId/polls`) sorted newest-first with deterministic `_id` cursor tie-breaking (`IXSCAN` + `LIMIT`, zero blocking sort)
  - `{ roomId: 1, status: 1, createdAt: -1, _id: -1 }` — covers status-filtered room poll listing (`?status=draft|active|closed`) via pure index scan without scanning non-matching poll states
- **Concurrency Note:** Draft edits and publish run as conditional `findOneAndUpdate` operations guarded by `{ _id, roomId, status: 'draft' }` (with `'options._id': { $all: retainedIds }` / `'options.1': { $exists: true }` and `$inc: { eventSequence: 1 }` on publish); poll closure runs in a conditional transaction (`status: 'active'`, `$inc: { eventSequence: 1 }`) so vote acceptance and closure serialize safely ([ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md)).

## Implemented Single-Choice Voting Collection & Schema

### 7. `votes` (`backend/src/modules/votes/models/vote.model.ts`)

| Field           | Type       | Constraints / Notes                                                                        |
| --------------- | ---------- | ------------------------------------------------------------------------------------------ |
| `_id`           | `ObjectId` | Primary key                                                                                |
| `pollId`        | `ObjectId` | Ref `Poll`, required                                                                       |
| `roomId`        | `ObjectId` | Ref `Room`, required                                                                       |
| `userId`        | `ObjectId` | Ref `User`, required                                                                       |
| `optionId`      | `ObjectId` | Selected embedded option ID belonging to `pollId`, required                                |
| `eventSequence` | `Number`   | Required, integer `>= 1`; exact monotonic `Poll.eventSequence` granted in vote transaction |
| `createdAt`     | `Date`     | Mongoose `timestamps: { createdAt: true, updatedAt: false }`                               |

- **Indexes & Query Patterns:**
  - `{ pollId: 1, userId: 1 }` (`unique: true`) — authoritative one-vote-per-user-per-poll uniqueness guarantee under concurrency and retries; also serves viewer vote lookups (`findUserVote`)
  - `{ pollId: 1, eventSequence: 1, optionId: 1 }` — covering aggregation index (`PROJECTION_COVERED` `IXSCAN`) for snapshot rebuilds (`$match: { pollId, eventSequence: { $lte: snapshotSeq } }`, `$group: { _id: '$optionId', count: { $sum: 1 } }`) and voted-user socket filtering

## Implemented Real-Time Chat Collection & Schema

### 8. `messages` (`backend/src/modules/chat/models/chatMessage.model.ts`)

| Field                    | Type           | Constraints / Notes                                                                                            |
| ------------------------ | -------------- | -------------------------------------------------------------------------------------------------------------- |
| `_id`                    | `ObjectId`     | Primary key                                                                                                    |
| `roomId`                 | `ObjectId`     | Ref `Room`, required                                                                                           |
| `senderId`               | `ObjectId`     | Ref `User`, required                                                                                           |
| `content`                | `String`       | Trimmed `1–2000` chars while `deletedAt === null`; cleared to `''` atomically on soft delete                   |
| `clientMessageId`        | `String`       | Required, trimmed, `8–128` chars (`[a-zA-Z0-9:_-]+`); client-generated idempotency identifier per send attempt |
| `editedAt`               | `Date \| null` | Default `null`; stamped atomically when message author edits content (`deletedAt: null` guarded)               |
| `deletedAt`              | `Date \| null` | Default `null`; stamped atomically on soft delete (`content: ''` cleared so deleted content never leaks)       |
| `createdAt`, `updatedAt` | `Date`         | Mongoose `timestamps: true`                                                                                    |

- **Indexes & Query Patterns:**
  - `{ roomId: 1, createdAt: -1, _id: -1 }` — covers newest-first cursor-paginated chat history (`GET /api/v1/rooms/:roomId/messages`) with deterministic `(createdAt, _id)` tie-breaking (`IXSCAN` + `LIMIT`, zero blocking sort)
  - `{ roomId: 1, senderId: 1, clientMessageId: 1 }` (`unique: true`) — enforces idempotent message creation across HTTP retries, Socket.IO retries, and concurrent duplicate requests; duplicate `11000` collisions look up and return the original persisted record
- **Deletion & Concurrency Note:** Edits and soft deletes run as single-document conditional `findOneAndUpdate` queries guarded by `{ _id, roomId, senderId, deletedAt: null }`. Deleting clears `content: ''` and sets `deletedAt`; repeated deletions return idempotent success (`deleted: true, content: null`), and editing deleted messages is rejected (`409 CHAT_MESSAGE_DELETED`).

## Planned Future Collections

- `notification_preferences` and optional `audit_logs` remain pending their respective feature branches.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [ADR 0008 — Cross-Origin Auth & CSRF](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md)
- [ADR 0010 — Email OTP Delivery & Rate Limiting](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)
- [ADR 0011 — Redis Temporary Email OTP Storage](./ADR/0011-redis-temporary-email-otp-storage.md)
- [ADR 0012 — Password Reset OTP Isolation & Grant Strategy](./ADR/0012-password-reset-otp-and-grant-strategy.md)
- [ADR 0013 — Room Code Generation, Membership Transactions & Owner Leave](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md)
