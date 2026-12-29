# 0002: Redis Client — node-redis

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

Voxora requires a managed Redis-compatible service for atomic vote acceptance and live aggregate counters, BullMQ background job coordination, ephemeral typing/presence state with TTLs, shared rate-limiting state, and optional token revocation tracking. `docs/PROJECT_SPECIFICATION.md` (Section 2.2 and Section 22) requires selecting and standardizing on a single Redis client (`ioredis` or `node-redis`).

## Alternatives Considered

- **Option A — `node-redis` (`redis` npm package):** Official Redis Inc. Node.js client with modern TypeScript definitions, native Promise APIs, Lua script helpers, and official adapter support in BullMQ v5/v6 (`createNodeRedisClient`).
- **Option B — `ioredis`:** Mature community client long used as BullMQ's default driver, with strong cluster/sentinel ergonomics, but representing a separate client API outside the official `redis` package.

## Decision

Standardize on **`node-redis`** (via the `redis` package) as the backend Redis client across application code and shared Redis infrastructure.

## Consequences and Trade-offs

- **Pros:** Single standardized client API maintained by Redis; clean TypeScript support; compatible with BullMQ's pluggable `RedisConnection.clientFactory` + `createNodeRedisClient` adapter, avoiding two unrelated Redis client styles in application modules.
- **Cons / Trade-offs:** Using `node-redis` with BullMQ requires configuring `RedisConnection.clientFactory` with BullMQ's `createNodeRedisClient` adapter and honoring BullMQ's connection lifecycle rules (lazy connection by BullMQ, separate connections for blocking workers/queues vs. general app commands).
- **Risk Mitigation:** Encapsulate `node-redis` initialization, error/reconnect event logging, ping/readiness checks, and graceful disconnect in `backend/src/database/redis/`, and isolate BullMQ client creation in the queue infrastructure module.

## Implementation Implications

- Add `redis` (`>=5.0.0` / current stable v6) to `backend/package.json`.
- Centralize client configuration (URL/credentials, TLS handling, error listeners, shutdown cleanup) in `backend/src/database/redis/`.
- Never crash or silently bypass startup failure logic during scaffolding/tests when no external Redis server is configured; surface live ping/ready status explicitly in readiness checks.
- Detailed Redis key schemas and Lua atomic scripts remain pending the voting and presence feature designs.
