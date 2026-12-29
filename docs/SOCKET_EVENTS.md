# Voxora Socket.IO Events

This document provides the starting reference for real-time communication contracts in **Voxora**.

For complete real-time security, durability, and client reconciliation requirements, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## Socket.IO Responsibility

Socket.IO serves as the bidirectional real-time transport layer connecting the React client and the Express/Node.js backend:

- Delivers low-latency room-scoped updates for active polls, live vote results, chat messages, edits/deletions, typing indicators, and ephemeral room presence.
- Coordinates acknowledgements for real-time client commands that require server confirmation.
- Supports client reconciliation with RTK Query caches and Redux state while treating the server and durable storage—not the socket connection—as the source of truth.
- Must not be used as a substitute for durable persistence; accepted durable data (such as chat messages and accepted votes) relies on MongoDB and/or the Redis-backed durability pipeline.

## Authentication and Authorization Overview

- **Authenticated Handshake:** Every Socket.IO connection is authenticated during the handshake, with `Origin` and credential checks aligned with the backend CORS and session policy.
- **Boundary Validation:** Every incoming event payload is validated on the server before processing.
- **Server-Side Room Authorization:** Room joins and all room-scoped events enforce membership and role permissions on the server; clients cannot subscribe to or broadcast to arbitrary rooms without authorization.
- **Broadcast Scoping:** Live results, chat updates, and presence changes are broadcast strictly to authorized room members, omitting private user data and secrets.
- **Abuse & Reliability Controls:** Per-user and per-socket rate limits, payload size caps, automatic TTL expiration for ephemeral typing/presence state, idempotency/correlation IDs for retries, and monotonic result versioning/sequence handling for stale-update prevention will be enforced.

## Planned Event Categories (High Level)

The central typed Socket.IO event contract will organize events across four high-level categories:

1. **Connection & Room Membership:** Handshake lifecycle, room join/leave flows, room access errors, and ephemeral participant presence updates.
2. **Polling & Live Results:** Poll lifecycle notifications (creation, updates, closure), vote submission/acknowledgement flows, and room-scoped aggregate result broadcasts.
3. **Chat & Typing Indicators:** Real-time message delivery, edits, deletions, and ephemeral typing start/stop state.
4. **System & Connection Status:** Standardized error notifications and connection/reconnection state feedback.

## Event Documentation

**Status: Pending.**

Exact event names, payload schemas, acknowledgement contracts, ordering/versioning fields, and reconnect state-recovery flows have not been finalized yet. They will be defined in a shared typed contract and documented here prior to implementing real-time features.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [API Documentation](./API_DOCUMENTATION.md)
