# Voxora Database Design

This document establishes the starting data-architecture boundaries between MongoDB Atlas and Redis for **Voxora**.

For full persistence requirements, voting durability warnings, and open decisions, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## MongoDB Responsibility

**MongoDB Atlas** serves as the durable system of record for persistent application state, with separate configurations for development, test, and production environments.

MongoDB is responsible for durably storing:

- User accounts and authentication credentials (hashed passwords; never plaintext passwords or raw refresh tokens)
- Hashed refresh sessions / refresh token state for rotation and reuse detection
- Rooms and room memberships/roles
- Polls, options, and poll lifecycle state
- Durable vote records and/or persisted poll vote aggregates (depending on the finalized vote durability contract)
- Room chat messages, edit/deletion state, and cursor-paginated message history
- User notification preferences
- Optional audit logs for sensitive administrative or moderation actions

## Redis Responsibility

A **managed Redis-compatible service** handles high-frequency atomic state, ephemeral coordination, and background job/stream support:

- **Atomic Vote Acceptance & Live Aggregation:** Performing atomic single-vote checks and live aggregate counter updates without creating write contention on single MongoDB poll documents during vote bursts.
- **Durable Vote Event / Queue Coordination:** Coordinating recoverable vote events or background jobs so workers can persist durable vote changes to MongoDB in batches idempotently.
- **Ephemeral Real-Time State:** Storing short-lived typing indicators and room presence data with TTL expiration (never treated as durable chat history).
- **Rate Limiting & Revocation:** Backing shared rate limits across HTTP and Socket.IO operations, and optionally storing revoked access-token identifiers (`jti`) with TTLs if immediate revocation is required.

> **Correctness constraint:** Vote persistence must **not** be implemented as a naive `GET`, MongoDB write, and `DEL` sequence. The durability contract, retry semantics, and failure-recovery strategy must be explicitly finalized via an [ADR](./ADR/README.md) before implementation.

## Planned Core Entities and Relationships (High Level)

At a conceptual level, the primary domain entities relate as follows:

- **Users** own credentials, profile settings, **Notification Preferences**, and **Refresh Sessions**.
- **Rooms** represent collaborative spaces created/managed by authorized users and linked to **Users** through **Room Memberships** (capturing membership and room roles).
- **Polls** belong to a **Room**, are created/managed by authorized room participants, and progress through lifecycle states (such as draft, active, closed, and archived).
- **Votes** link an authorized **User** to a selected option within a **Poll**, enforcing one-vote-per-user-per-poll semantics (unless future poll settings explicitly allow changes).
- **Messages** belong to a **Room** and an authoring **User**, supporting stable identifiers, chronological cursor pagination, and user/moderator edit and deletion rules.
- **Audit Logs** (optional) capture sensitive administrative or moderation events for traceability.

## Data Consistency Considerations

- **MongoDB vs. Redis Boundaries:** Ephemeral state (typing, transient presence) lives only in Redis with TTL expiry; durable domain data (users, rooms, polls, messages, accepted votes) must be reliably persisted in MongoDB.
- **Vote Durability & Idempotency:** Workers persisting Redis-buffered or queued votes to MongoDB must handle retries safely via idempotency keys and unique constraints, avoid double-counting on duplicate job delivery, and reconcile aggregate counters with durable records when needed.
- **Concurrency & Poll Closure:** Vote acceptance and poll closure must be serialized cleanly so votes cannot be accepted after a poll closes.
- **Growth & Query Discipline:** Unbounded embedded arrays for chat messages or votes must be avoided. Collections that grow over time (such as messages) require cursor pagination and indexes aligned with verified query patterns.
- **Transactions & Retention:** Multi-document MongoDB transactions should be used only where multi-document atomicity is genuinely required and supported by the Atlas deployment tier. Retention and deletion behavior for user data and messages must be defined explicitly before implementation.

## Detailed Schema Design

**Status: Pending.**

Concrete collection schemas, field definitions, data types, validation rules, index specifications, TTL values, Redis key schemas, and the selection between Mongoose and the official MongoDB driver (as well as Redis client/queue selection) will be documented here once the corresponding [ADRs](./ADR/README.md) and feature designs are approved.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [Architecture Decision Records (ADRs)](./ADR/README.md)
