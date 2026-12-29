# Voxora Architecture Overview

This document provides a concise starting point for understanding the system architecture of **Voxora**.

For the authoritative engineering baseline, non-functional requirements, and open architectural decisions, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## Architecture Overview

Voxora is built as a TypeScript full-stack web application with clear separation between client and server responsibilities:

- **Frontend:** A React + TypeScript single-page application (SPA) built with Vite and hosted on **Vercel**.
- **Backend:** A Node.js + Express + Socket.IO server deployed as a single modular monolith service on **Render**.
- **Primary Durable Database:** **MongoDB Atlas** for durable domain data.
- **In-Memory Coordination & Ephemeral Store:** A **managed Redis-compatible service** for atomic vote acceptance/aggregation, background job/stream coordination, rate limiting, and ephemeral state.
- **Background Workers:** Asynchronous job/worker processing for durable, idempotent persistence of aggregated or queued operations to MongoDB.

All client-to-server communication occurs over HTTPS and authenticated WebSockets (`WSS`).

## Modular Monolith Approach

The backend uses a **modular monolith** architecture rather than premature microservices:

- Keeps deployment, testing, observability, and operational complexity aligned with the initial hosting footprint (one Render service, Vercel SPA, MongoDB Atlas, and managed Redis).
- Enforces clean domain boundaries across modules (`auth`, `users`, `rooms`, `polls`, `votes`, `chat`, and `notifications`) so features remain isolated and maintainable.
- Separates transport, business rules, and persistence inside each module:
  - **Routes** map HTTP endpoints to middleware and controllers.
  - **Controllers and Socket handlers** stay thin and delegate work to services.
  - **Services / use cases** own business logic and orchestration.
  - **Repositories and models** encapsulate MongoDB access and constraints.
  - **Validators** enforce schema validation at system boundaries.

## Frontend / Backend Separation

- The **frontend** (`frontend/`) handles presentation, Atomic Design UI composition, client-side routing, form UX, optimistic state reconciliation, and local/cached state management via Redux Toolkit and RTK Query.
- The **backend** (`backend/`) is the sole authority for identity, authentication, authorization, validation, vote uniqueness, poll lifecycle rules, durable persistence, and room-scoped broadcasting.
- Because the frontend and backend may operate across different Vercel and Render domains, cross-origin configuration requires an explicit CORS allowlist, credentialed requests, secure cookie attributes, and CSRF protection for cookie-authenticated state-changing endpoints.

## Main Architectural Components

1. **Client Application (React + TypeScript):**
   - Atomic Design component hierarchy (`atoms`, `molecules`, `organisms`, `templates`) and domain feature modules.
   - RTK Query for server-owned state; Redux slices for shared client state; Socket.IO Client for real-time updates.
2. **Backend HTTP API & Socket.IO Server (Node.js + Express + Socket.IO):**
   - Versioned REST API (`/api/v1`) and authenticated WebSocket gateway with centralized error handling, Zod validation, Helmet security headers, rate limiting, and structured Pino logging.
3. **MongoDB Atlas:**
   - System of record for durable entities (users, hashed refresh sessions, rooms, memberships, polls, durable votes, messages, notification preferences, and optional audit logs).
4. **Managed Redis & Background Jobs:**
   - Fast atomic vote deduplication and temporary live counters, durable queue/stream event recording, ephemeral typing/presence state, rate-limit tracking, and background persistence workers.

## Data Flow Overview

- **Standard HTTP Requests:** The frontend sends requests (managed via RTK Query where appropriate) to `/api/v1` routes. Middleware handles CORS, rate limits, authentication, and Zod validation; thin controllers delegate to services and repositories backed by MongoDB Atlas, returning standardized response envelopes.
- **High-Concurrency Voting:** When a participant submits a vote, the backend authenticates and authorizes room membership and poll state, atomically validates single-vote eligibility and increments live aggregate state in Redis, records a recoverable vote event according to the finalized durability contract before acknowledging, broadcasts aggregate updates to authorized room members, and asynchronously persists durable vote data to MongoDB idempotently via background workers.
- **Real-Time Chat:** Chat messages are validated and authorized on the server, persisted durably in MongoDB (with idempotency/correlation support to prevent duplicate writes on retries), broadcast only to authorized room members, and retrieved historically via cursor pagination.

## Real-Time Communication Overview

- Socket.IO provides low-latency, room-scoped real-time delivery for poll results, chat messages, edits/deletions, typing indicators, and ephemeral presence.
- Socket handshakes are authenticated, every event payload is validated, and room actions require server-side membership and role authorization.
- Socket.IO is strictly a transport layer—not a substitute for durable persistence or an uncontrolled second source of client state. Clients reconcile socket events with RTK Query caches and Redux state and recover authoritative state upon reconnection.

## Related Documentation & Open Decisions

Detailed implementation choices listed in Section 22 of [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md)—such as ODM/driver choice, Redis client and queue mechanism, exact vote durability contract, cookie/CSRF strategy, and styling library—must be documented explicitly as [Architecture Decision Records](./ADR/README.md) before implementing the related features.

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Database Design](./DATABASE_DESIGN.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [Socket.IO Events](./SOCKET_EVENTS.md)
- [Architecture Decision Records (ADRs)](./ADR/README.md)
