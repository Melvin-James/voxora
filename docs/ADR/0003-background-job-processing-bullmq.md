# 0003: Background Job Processing — BullMQ

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

Voxora must decouple bursty real-time operations—especially batched/asynchronous durable persistence of accepted votes from Redis into MongoDB Atlas—from interactive HTTP and Socket.IO request paths. The engineering specification calls for selecting a background job/stream mechanism capable of retries, backoff, idempotent processing, and graceful shutdown.

## Alternatives Considered

- **Option A — BullMQ:** Mature Redis-backed job queue with built-in worker pools, retries with exponential backoff, stalled-job recovery, rate limiting, job IDs for deduplication, graceful shutdown (`close()`), and official `node-redis` adapter support.
- **Option B — Raw Redis Streams:** Lower-level stream primitive (`XADD`/`XREADGROUP`/`XACK`) with minimal abstraction, but requires implementing consumer group recovery, backoff retries, dead-letter handling, and lifecycle management manually.
- **Option C — In-process `setInterval` / in-memory queues:** Fragile across restarts and crashes, directly violating Section 7.2 of `docs/PROJECT_SPECIFICATION.md`.

## Decision

Standardize on **BullMQ** for background job orchestration and worker processing, connected to Redis via BullMQ's `node-redis` adapter (`RedisConnection.clientFactory` + `createNodeRedisClient`) in alignment with [ADR 0002](./0002-redis-client-node-redis.md).

## Consequences and Trade-offs

- **Pros:** Built-in job state lifecycle, automatic retries and exponential backoff, stalled-job detection, job deduplication keys, and standardized worker shutdown hooks.
- **Cons / Trade-offs:** Adds queue operational concepts (queue lag, failed-job inspection, dead-letter handling) and requires Redis to enforce `noeviction` memory policy in production so BullMQ keys are never evicted. Using BullMQ alone also does not automatically guarantee zero data loss between Redis counter updates and job creation unless both are coordinated safely (see [ADR 0009](./0009-vote-acknowledgement-and-durability-strategy.md)).
- **Risk Mitigation:** Register the `node-redis` factory cleanly before instantiating queues/workers, keep queue initialization lazy/safe when Redis is disconnected in tests, and enforce explicit idempotency in all job handlers.

## Implementation Implications

- Add `bullmq` to `backend/package.json` and establish queue/worker foundation modules under `backend/src/infrastructure/queue/`.
- Ensure graceful shutdown closes workers and queues cleanly before closing Redis and MongoDB connections.
- Do not instantiate live Redis connections at import time so unit/HTTP integration tests can run without external Redis infrastructure.
