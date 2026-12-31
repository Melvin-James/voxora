# 0009: Vote Acknowledgement and Redis-to-MongoDB Durability Strategy

- **Status:** Accepted (Option A — Synchronous MongoDB Transactional Durability + Redis Contiguous-Watermark Live Aggregation)
- **Date:** 2026-12-31

## Context / Problem

Voxora must enforce strict one-vote-per-user-per-poll invariants, maintain accurate aggregate tallies under concurrent voting and poll closure, recover cleanly from Redis restarts or key expiration, and avoid silent vote loss (`docs/PROJECT_SPECIFICATION.md` Sections 7 & 22).

Live inspection of the configured **Upstash Redis** instance (`upstash_version: 1.19.11`, Redis `8.4.0` protocol) established critical operational constraints:

- `maxmemory`: `64.000 MB` with `maxmemory_policy: noeviction`
- Administrative commands `CONFIG GET` / `INFO persistence` are disabled or return empty in the managed multi-tenant tier, so durable synchronous disk persistence (`appendfsync always`) cannot be verified or enforced by the application.

Per `docs/PROJECT_SPECIFICATION.md`, naive counter flushing (`GET -> MongoDB write -> DEL`) is explicitly prohibited, and an unverified Redis write-behind buffer (Option B) cannot provide zero-loss durability under a un-verifiable managed persistence SLA and 64 MB memory ceiling.

## Alternatives Considered

- **Option A (Selected) — MongoDB-First Transactional Acceptance + Redis Contiguous-Watermark Live Hash + BullMQ Reconciliation:**
  - Advance `Poll.eventSequence` conditionally inside a MongoDB ACID transaction (`status: 'active'`) alongside inserting the durable `Vote` document (`unique (pollId, userId)`), commit MongoDB first as the authoritative linearization point, then apply the event atomically to Redis via contiguous-watermark Lua scripts and enqueue idempotent BullMQ reconciliation on gaps/misses.
- **Option B (Rejected) — Redis-Buffered Acceptance + Deferred BullMQ Batch Flush:**
  - Lower tail latency during bursts, but risks silently losing acknowledged votes if managed Redis drops un-fsynced memory or hits 64 MB `noeviction` errors before workers drain.

## Decision

Adopt **Option A** with bounded memory and strict sequence invariants:

1. **Authoritative Linearization Point (MongoDB Transaction):**
   - `Poll` documents (`backend/src/modules/polls/models/poll.model.ts`) store a required non-negative `eventSequence` (default `0`, legacy missing documents normalized as `0`).
   - Transitions advance `eventSequence` monotonically: draft creation = `0`, draft edits = unchanged, `publish` = `1`, each accepted vote (`POST /api/v1/rooms/:roomId/polls/:pollId/votes`) = `+1`, and `close` (`POST /api/v1/rooms/:roomId/polls/:pollId/close`) = `+1`.
   - Vote submission executes inside `runInMongoTransaction`: conditionally update `Poll` where `{ _id: pollId, roomId, status: 'active', 'options._id': optionId }` (`$inc: { eventSequence: 1 }`) and insert `Vote` (`{ pollId, roomId, userId, optionId, eventSequence }`). Duplicate `(pollId, userId)` errors abort the entire transaction so no orphaned sequence increment is committed (`409 VOTE_ALREADY_CAST`), and concurrent closure serializes cleanly (`409 POLL_CLOSED`).

2. **Bounded Redis Live Projection (Zero Per-Voter Sets):**
   - Redis stores **no per-voter user ID sets**. Each active or recently closed poll uses at most one Hash key `voxora:poll:{pollId}:results` (`{pollId}` hash-tag) with fields `watermark`, `status`, `total`, and `opt:<optionId>`.
   - TTLs keep Redis memory bounded: **604,800s (7 days)** for active polls (refreshed on contiguous updates/rebuilds) and **86,400s (24 hours)** for closed polls.

3. **Contiguous Sequence Watermark Invariant & Lua Scripts:**
   - Implemented in `backend/src/modules/votes/stores/redisVoteResults.store.ts` (`APPLY_VOTE_IF_CONTIGUOUS_LUA`, `APPLY_CLOSE_IF_CONTIGUOUS_LUA`, `SET_REBUILT_RESULTS_LUA`):
     - Watermark `W` guarantees every durable event up to sequence `W` is reflected **exact-once**.
     - `seq <= watermark` -> `ALREADY_APPLIED` (idempotent no-op).
     - `seq == watermark + 1` -> `APPLIED` (atomically increments option + total and advances `watermark`).
     - `seq > watermark + 1` -> `GAP_DETECTED` (does **not** mutate counts or advance watermark; triggers snapshot rebuild).
     - Missing hash -> `NEEDS_REBUILD` (never assumes zero counts for an uncached key).
     - Rebuilds use `SET_REBUILT_RESULTS_LUA` (`ALREADY_NEWER` / `KEPT_NEWER` protection when `existingWatermark >= rebuiltWatermark`) so stale rebuilds cannot overwrite newer contiguous updates.

4. **Authoritative Snapshot Rebuild & HTTP Fallback:**
   - `buildAuthoritativeSnapshotFromMongo(roomId, pollId)` reads the Poll and aggregates matching Votes (`eventSequence <= poll.eventSequence`) inside a single MongoDB snapshot transaction using the covered index `{ pollId: 1, eventSequence: 1, optionId: 1 }`, coalesced via an in-process single-flight map (`singleFlightRebuilds`) cleared in `finally`.
   - If Redis is unavailable, evicted/full, or stale (`result.resultVersion < eventSequence`), `POST .../votes` and `GET .../results` fall back transparently to the authoritative MongoDB snapshot rather than returning stale counts or failing post-commit reads.

5. **Best-Effort BullMQ Recovery (`vote-reconciliation`):**
   - `BullMQVoteReconciliationDispatcher` (`backend/src/modules/votes/jobs/voteReconciliation.job.ts`) enqueues idempotent `reconcile-poll-results` jobs with deterministic hyphenated IDs (`reconcile-${pollId}-${eventSequence}`) on Redis `GAP_DETECTED` or post-commit cache sync errors. Workers invoke `reconcilePollResults` and drain cleanly on shutdown via `closeBullMQWorkers`.

6. **Backend-Enforced Results Visibility:**
   - `formatResultsForViewer` (`backend/src/modules/votes/votes.dtos.ts`) and `createSocketPollRealtimePublisher` (`backend/src/infrastructure/socket/socketServer.ts`) enforce the visibility rules uniformly: `draft` polls hide results, active polls withhold `resultVersion`/`totalVotes`/option counts & percentages (`null`) from non-owner non-voters and exclude their sockets from active `poll:results:updated` deliveries, room owners always see live active tallies, and `closed` polls reveal final tallies to all authorized room members.

## Consequences and Trade-offs

- **Guarantees:** Accepted votes (`201 Created`) are durable in MongoDB Atlas prior to HTTP acknowledgement, strictly one-vote-per-user, immune to Redis restarts/eviction/out-of-order updates, and serialized with poll closure.
- **Trade-offs:** Each accepted vote incurs one MongoDB transaction RTT alongside the post-commit Redis Lua update (`O(1)` key size, zero per-voter Redis sets), trading micro-batch throughput for verifiable zero-loss durability within Upstash's 64 MB free-tier constraints.
