# 0001: MongoDB Access Layer — Mongoose

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

Voxora uses MongoDB Atlas as its durable system of record for users, hashed refresh sessions, rooms, room memberships, polls, durable votes, chat messages, notification preferences, and optional audit logs. The engineering baseline (`docs/PROJECT_SPECIFICATION.md`, Section 2.2 and Section 22) requires choosing between Mongoose and the official native MongoDB Node.js driver without mixing data-access approaches unnecessarily.

## Alternatives Considered

- **Option A — Mongoose ODM:** Provides schema definitions, built-in validation hooks, index declarations, middleware, TypeScript typing patterns, and explicit model/repository encapsulation.
- **Option B — Official MongoDB Node.js Driver:** Lighter runtime abstraction and direct driver control without ODM overhead, but requires building or integrating separate schema enforcement, casting, timestamp management, and index declaration conventions manually.

## Decision

Standardize on **Mongoose** as the sole MongoDB data-access library across the backend. All Mongoose schemas and models will live behind domain repositories so services remain decoupled from direct persistence queries.

## Consequences and Trade-offs

- **Pros:** Consistent schema structure, declarative index definitions, automatic `createdAt`/`updatedAt` timestamp handling, and built-in validation/unique constraint support alongside Zod boundary validation.
- **Cons / Trade-offs:** Adds ODM overhead and Mongoose-specific document hydration semantics; requires discipline to prevent Mongoose document leakage across controller/API boundaries.
- **Risk Mitigation:** Keep Mongoose models and queries confined to repository layers (`repositories/` and `models/`), convert documents to plain DTOs/domain objects before returning from services, and disable `autoIndex` or govern index creation explicitly in production deployments when appropriate.

## Implementation Implications

- Add `mongoose` as a backend dependency and initialize connection lifecycle management in `backend/src/database/mongodb/`.
- Distinguish application liveness from MongoDB readiness in the backend health/readiness endpoints by inspecting live Mongoose connection state rather than assuming connectivity.
- Ensure graceful shutdown drains HTTP/socket/worker activity before closing the Mongoose connection.
- Detailed collection schemas and indexes remain pending feature-level data modeling in [DATABASE_DESIGN.md](../DATABASE_DESIGN.md).
