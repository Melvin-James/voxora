# Voxora Socket.IO Events

This document describes the established Socket.IO integration boundaries for **Voxora**.

For complete real-time security, durability, and client reconciliation requirements, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## Socket.IO Responsibility & Established Foundation

Socket.IO acts strictly as the bidirectional real-time transport layer—never as durable storage or an unvalidated source of truth.

During application scaffolding, clean server and client initialization boundaries were established without inventing product-specific events:

- **Backend (`backend/src/infrastructure/socket/`):**
  - `socketServer.ts` (`createSocketServer`) attaches Socket.IO to the Node.js `http.Server` with explicit CORS allowlist validation (`CORS_ORIGIN`, `credentials: true`), structured connection/disconnect/error logging, and a dedicated handshake middleware boundary where server-side authentication will be enforced before real-time feature channels are enabled.
  - `socketEvents.ts` holds centralized lifecycle constants (`SOCKET_LIFECYCLE_EVENTS`) and placeholder typed event maps (`ClientToServerEvents`, `ServerToClientEvents`, `InterServerEvents`, `SocketData`).
- **Frontend (`frontend/src/services/socket/`):**
  - `socketClient.ts` initializes `socket.io-client` lazily with `autoConnect: false` and `withCredentials: true` so connections never open automatically before auth/feature wiring.
  - `socketEvents.ts` centralizes client-side lifecycle constants and placeholder typed event maps, paired with `uiSlice` (`socketStatus`) in Redux.

## Authentication and Authorization Overview

- Authentication is **not yet implemented** in the scaffolded socket handshake; no feature events or namespaces are exposed yet.
- Future real-time features must authenticate the handshake server-side, validate every event payload with Zod, enforce room membership/role checks before joining or emitting to rooms, apply rate limits and payload caps, and never bypass auth checks.

## Planned Event Categories (High Level)

When feature implementation begins, the centralized typed Socket.IO contract will cover four high-level categories:

1. **Connection & Room Membership**
2. **Polling & Live Results**
3. **Chat & Typing Indicators**
4. **System & Connection Status**

## Event Documentation

**Status: Pending.**

No product-specific Socket.IO events or payload contracts have been finalized or implemented yet. Exact event names, schemas, acknowledgements, versioning/sequence metadata, and reconnect recovery contracts will be documented here with their respective feature specifications.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [API Documentation](./API_DOCUMENTATION.md)
