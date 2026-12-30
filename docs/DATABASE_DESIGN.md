# Voxora Database Design

This document establishes the data-architecture boundaries and scaffolded connection modules between MongoDB Atlas and Redis for **Voxora**.

For full persistence requirements, voting durability warnings, and open decisions, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## MongoDB Responsibility & Established Access Layer

**MongoDB Atlas** serves as the durable system of record, accessed via **Mongoose** ([ADR 0001](./ADR/0001-mongodb-access-layer-mongoose.md)).

- **Bootstrap Module:** `backend/src/database/mongodb/mongooseClient.ts`
  - Encapsulates `connectMongoDB`, `disconnectMongoDB`, and `getMongoHealthStatus`, plus connection lifecycle logging (`connected`, `disconnected`, `reconnected`, `error`).
  - Sets `strictQuery: true` and fails startup clearly in `backend/src/server.ts` whenever a required or configured MongoDB connection fails.
  - `getMongoHealthStatus` distinguishes `'not_configured'`, `'down'`, and `'up'` by verifying `mongoose.connection.readyState === 1` and executing `admin().ping()` rather than assuming connectivity.
- **Planned Durable Responsibilities:** Users and hashed credentials, hashed refresh sessions/tokens, rooms and memberships/roles, polls, durable vote records, chat messages, notification preferences, and optional audit logs.

## Redis Responsibility & Established Access Layer

A **managed Redis-compatible service** handles atomic vote state, BullMQ job coordination, rate limits, and ephemeral real-time state, accessed via **`node-redis`** ([ADR 0002](./ADR/0002-redis-client-node-redis.md)) and **BullMQ** ([ADR 0003](./ADR/0003-background-job-processing-bullmq.md)).

- **Scaffolded Modules:**
  - `backend/src/database/redis/redisClient.ts` — Manages `node-redis` (`createClient`), error/ready logging, graceful `quit()`, and `getRedisHealthStatus` (verifying `client.isReady` and `client.ping() === 'PONG'`).
  - `backend/src/infrastructure/queue/bullmq.ts` — Configures `RedisConnection.clientFactory` with BullMQ's `createNodeRedisClient` adapter so BullMQ queues and workers share the standardized `node-redis` client without connecting eagerly at import time.

> **Correctness constraint:** Vote persistence must **not** be implemented as a naive `GET`, MongoDB write, and `DEL` sequence. The durability boundary, managed Redis persistence SLA, and reconciliation strategy documented in [ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md) must be finalized and approved before implementing voting.

## Planned Core Entities and Relationships (High Level)

At a conceptual level, the primary domain entities will relate as follows:

- **Users** own credentials, profile settings, **Notification Preferences**, and **Refresh Sessions**.
- **Rooms** represent collaborative spaces linked to **Users** through **Room Memberships**.
- **Polls** belong to a **Room** and progress through lifecycle states (such as draft, active, closed, and archived).
- **Votes** link an authorized **User** to a selected option within a **Poll**, enforcing one-vote-per-user-per-poll semantics.
- **Messages** belong to a **Room** and an authoring **User**, supporting cursor-paginated history and ownership-based edit/deletion rules.
- **Audit Logs** (optional) record sensitive administrative or moderation events.

## Data Consistency Considerations

- Ephemeral state (typing indicators, transient presence) lives only in Redis with TTL expiry; durable domain records belong in MongoDB.
- BullMQ workers persisting queued/batched vote state to MongoDB must use idempotency keys and unique constraints so retries do not double-count votes.
- Poll closure and vote submission must be serialized cleanly so votes cannot be accepted after a poll closes.
- Growing collections such as chat messages must avoid unbounded embedded arrays and rely on cursor pagination and query-aligned indexes.

## Detailed Schema Design

**Status: Pending.**

No Mongoose schemas, collections, fields, or indexes have been created during application scaffolding. Concrete schemas, index definitions, TTLs, and Redis key patterns will be designed and documented here with their respective feature specifications.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [ADR 0001 — Mongoose](./ADR/0001-mongodb-access-layer-mongoose.md)
- [ADR 0002 — node-redis](./ADR/0002-redis-client-node-redis.md)
- [ADR 0003 — BullMQ](./ADR/0003-background-job-processing-bullmq.md)
- [ADR 0009 — Vote Durability Strategy](./ADR/0009-vote-acknowledgement-and-durability-strategy.md)
