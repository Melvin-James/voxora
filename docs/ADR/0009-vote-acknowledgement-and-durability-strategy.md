# 0009: Vote Acknowledgement and Redis-to-MongoDB Durability Strategy

- **Status:** Proposed — Baseline Architecture Approved; Exact Acknowledgement Boundary and Managed Redis SLA Require Further Approval Before Voting Implementation
- **Date:** 2026-12-29

## Context / Problem

Voxora must handle high-concurrency voting bursts without creating MongoDB single-document write contention, while maintaining strict one-vote-per-user-per-poll correctness and preventing silent vote loss (`docs/PROJECT_SPECIFICATION.md`, Section 7 and Section 22 item 5). The approved stack uses **node-redis** (`redis`), **BullMQ** (via BullMQ's `node-redis` adapter), and **Mongoose** (MongoDB Atlas).

Per `docs/PROJECT_SPECIFICATION.md` Section 7.2, naive counter flushing (`GET -> MongoDB write -> DEL`) is explicitly prohibited because crashes, overlaps, key evictions, or retries can lose or double-count votes.

## Alternatives Considered

- **Option A — Synchronous Durable Write Before Acknowledgement + Redis Live Aggregation:**
  - Persist an individual durable vote record (or write-ahead event) to MongoDB Atlas (enforcing a unique `(pollId, userId)` constraint) before acknowledging the vote, while updating Redis live aggregate counters and broadcasting room-scoped results via Socket.IO (or reconciling via BullMQ on transient Redis mismatch).
  - **Pros:** Survives complete Redis data loss or restart once acknowledged; simplest recovery path.
  - **Cons:** Higher MongoDB write load and tail latency per vote during bursts.
- **Option B — Atomic Redis Acceptance + Durable BullMQ Enqueue Before Acknowledgement + Idempotent Batch Persistence:**
  - An atomic Redis Lua script validates poll state/one-vote-per-user, increments live poll aggregates, and records a unique vote event / BullMQ job idempotently before acknowledging the vote; BullMQ workers asynchronously persist batched durable vote records and aggregates to MongoDB with idempotency keys and unique constraints.
  - **Pros:** Very low vote-burst latency and reduced synchronous MongoDB write pressure.
  - **Cons:** Cannot guarantee zero data loss if the managed Redis service experiences unpersisted memory loss, crash before disk fsync, or eviction prior to BullMQ worker completion; requires strict Redis persistence (`AOF`), `noeviction` policy, and queue/reconciliation monitoring.

## Decision

Adopt the following **baseline architectural rules** using `node-redis`, `BullMQ`, and `Mongoose`, while requiring explicit approval of the concrete durability boundary before implementing voting:

1. **No in-memory-only vote state and no naive `GET/write/DEL` flushing.**
2. **Atomic single-vote enforcement** must execute server-side in Redis (via atomic Lua script) and be backed by unique constraints in MongoDB on durable vote records.
3. **Idempotent BullMQ persistence:** Background workers must persist durable vote records/aggregates to MongoDB using idempotency keys / unique `(pollId, userId)` constraints so retries and duplicate job deliveries never double-count votes.
4. **Result versioning & graceful shutdown:** Broadcasts carry monotonic version/sequence metadata so clients ignore stale updates; graceful shutdown drains active BullMQ workers before closing Redis and MongoDB connections.

### Aspects Requiring Further Approval Before Voting Implementation

Because zero data loss cannot be claimed without an explicit infrastructure persistence SLA and write-path choice, the following must be approved prior to implementing the voting feature:

1. **Acknowledgement boundary:** Select **Option A** (synchronous MongoDB durable vote write before client ack) vs. **Option B** (atomic Redis Lua acceptance + BullMQ durable queue commit before client ack).
2. **Managed Redis durability SLA & configuration:** Confirm provider AOF/RDB persistence settings, `appendfsync` policy, backup/replication guarantees, memory limits, and `noeviction` eviction policy.
3. **Poll closure serialization & late votes:** Define the atomic lock/state transition between poll closing and in-flight vote submissions.
4. **Maximum acceptable MongoDB persistence lag & reconciliation:** Define batch window/flush SLA and periodic or on-close reconciliation between durable MongoDB vote records and Redis live counters.

## Intended Guarantees and Failure Behavior

- **Intended Guarantees (within chosen SLA):**
  - A user cannot successfully record more than one vote per poll (unless future poll rules explicitly permit vote changes).
  - Duplicate or retried vote requests / BullMQ jobs are idempotent and do not inflate option counts.
  - Results broadcast to room members reflect validated server state, not untrusted client counts.
  - **No zero-data-loss guarantee is claimed** for Redis-buffered votes prior to MongoDB persistence unless synchronous MongoDB writes (Option A) or verified synchronous Redis persistence + replication (Option B SLA) is approved and tested.
- **Failure Behavior:**
  - **Redis unavailable during vote submission:** Fail closed (reject the vote with a transient service error rather than falling back to unsafe uncoordinated state or falsely acknowledging acceptance).
  - **MongoDB unavailable during BullMQ worker execution:** BullMQ retains the job and retries with exponential backoff; live Redis state continues serving reads until MongoDB recovers or dead-letter thresholds trigger alerts.
  - **Worker crash mid-batch:** BullMQ detects stalled jobs and re-delivers them; idempotent MongoDB upserts/unique constraints prevent double-counting.
  - **Redis cache eviction/cold restart after MongoDB persistence:** Live aggregates can be rebuilt/reconciled from durable MongoDB vote records.

## Consequences and Trade-offs

- **Pros:** Enforces correctness-first boundaries, aligns BullMQ (`createNodeRedisClient`) with `node-redis` and Mongoose, and prevents accidental data-loss bugs from naive Redis counter designs.
- **Cons / Trade-offs:** Requires additional reconciliation and failure-path testing; leaves final Option A vs. Option B choice open until managed Redis provider capabilities and load targets are finalized.

## Implementation Implications

- During scaffolding, establish only the `node-redis` connection module, `BullMQ` queue/worker foundation (`backend/src/infrastructure/queue/`), `Mongoose` connection module, and safe graceful shutdown hooks.
- Do not implement vote endpoints, Lua scripts, or vote queues until the open approval items above are resolved.
