# Voxora Backend

The server-side application for **Voxora**, responsible for API endpoints, authentication and authorization, real-time room communication, poll/vote correctness, durable data persistence, and background processing.

For full backend requirements, standards, and architectural rules, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Expose the versioned HTTP REST API (`/api/v1`) and authenticated Socket.IO server.
- Enforce authentication, refresh-token rotation/reuse detection, CSRF protection, and server-side authorization for all room, poll, vote, and chat operations.
- Validate all untrusted HTTP and WebSocket inputs at system boundaries.
- Coordinate high-concurrency vote acceptance in Redis alongside durable, idempotent persistence to MongoDB Atlas.
- Persist chat history, manage cursor pagination, and broadcast authorized room-scoped updates.
- Provide structured logging, rate limiting, security headers, health/readiness checks, and graceful shutdown.
- Deployed as a single backend service on **Render**.

## Planned Technology Stack

- **Runtime & Framework:** Node.js LTS, TypeScript (strict mode), Express, Socket.IO
- **Database:** MongoDB Atlas (Mongoose or the official MongoDB driver — decision pending ADR)
- **Cache, Coordination & Queues:** Managed Redis-compatible service (`ioredis` or `node-redis`, with BullMQ or Redis Streams where appropriate — decision pending ADR)
- **Validation, Security & Logging:** Zod, Helmet, explicit CORS allowlist, Redis-backed rate limiting, Pino
- **API Docs:** OpenAPI
- **Testing:** Vitest or Jest (decision pending), Supertest, Socket.IO client (integration tests), k6 (load testing)

## Architecture Overview

The backend is structured as a **modular monolith** organized by domain (`src/modules/`), separating transport, business logic, and persistence within each module:

- **Domain modules:** `auth`, `users`, `rooms`, `polls`, `votes`, `chat`, and `notifications`.
- **Layered responsibilities:**
  - **Routes:** Map HTTP paths to middleware and controllers.
  - **Controllers & Socket Handlers:** Thin transport adapters that delegate to services without embedding business rules or database queries.
  - **Validators:** Enforce strict schema validation at HTTP and Socket.IO boundaries.
  - **Services / Use Cases:** Implement domain rules and orchestrate workflows.
  - **Repositories & Models:** Encapsulate MongoDB queries, schemas, constraints, and indexes.
  - **Jobs / Workers & Infrastructure:** Isolate database, Redis, queue/stream processing, logging, and Socket.IO setup.

## Database and Redis Responsibilities

- **MongoDB Atlas (Durable Storage):** System of record for users, hashed refresh sessions/tokens, rooms, room memberships, polls, durable vote records, chat messages, notification preferences, and optional audit logs.
- **Managed Redis (Ephemeral State, Aggregation & Coordination):**
  - Atomic vote acceptance, duplicate-vote prevention, and live aggregate counters.
  - Durable event/job coordination so background workers persist batched or queued vote updates to MongoDB idempotently (avoiding fragile `GET`/`write`/`DEL` counter-flush patterns).
  - Ephemeral room presence and auto-expiring typing indicators.
  - Distributed/shared rate-limiting state and optional access-token `jti` revocation tracking.

## API and Real-Time Communication Responsibilities

- **REST API (`/api/v1`):** Resource-oriented endpoints with centralized error handling, common success/error response envelopes, parameterized validation, and OpenAPI specification coverage.
- **Socket.IO Server:** Authenticated handshake, `Origin`/credential validation, per-event payload validation, server-side room membership checks, per-user/per-socket rate limits, payload size limits, room-scoped broadcasts (live poll aggregates, chat events, typing/presence), and idempotent acknowledgements.

## Development Setup

**Status: Pending.**

The backend application has not been initialized yet. Package installation, local runtime dependencies (MongoDB/Redis/Docker), scripts, and `.env.example` templates will be documented here when scaffolding begins.

## Testing

**Status: Pending.**

Planned backend test suites include:

- Unit tests for services, validators, utilities, and domain rules
- Repository tests against controlled test doubles or test database instances
- HTTP integration tests with Supertest (including auth, authorization, and validation)
- Multi-client Socket.IO integration tests
- Redis atomic voting, idempotency, worker retry, and outage/failure-path tests
- Load and performance tests with k6

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [Architecture Overview](../docs/ARCHITECTURE.md)
- [Database Design](../docs/DATABASE_DESIGN.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
