# Voxora Socket.IO Events

This document describes the Socket.IO real-time integration, handshake authentication, rate limiting, and client lifecycle for **Voxora**.

For complete real-time security, durability, and client reconciliation requirements, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## Socket.IO Responsibility & Established Foundation

Socket.IO acts strictly as the bidirectional real-time transport layer—never as durable storage or an unvalidated source of truth.

- **Backend (`backend/src/infrastructure/socket/`):**
  - `socketServer.ts` (`createSocketServer`) attaches Socket.IO to the Node.js `http.Server`, validates `CORS_ORIGIN` (`credentials: true`), enforces server-side handshake authentication and rate limiting, and exposes `system:error` notifications on event-rate violations.
  - `socketEvents.ts` holds centralized lifecycle constants (`SOCKET_LIFECYCLE_EVENTS`) and typed event maps (`ClientToServerEvents`, `ServerToClientEvents`, `InterServerEvents`, `SocketData`).
- **Frontend (`frontend/src/services/socket/` & `frontend/src/hooks/useAuthenticatedSocket.ts`):**
  - `socketClient.ts` initializes `socket.io-client` lazily with `autoConnect: false` and `withCredentials: true`.
  - `useAuthenticatedSocket` connects ONLY once an in-memory `accessToken` is established (`auth: { token }`), updates `socket.auth.token` across token refreshes, and disconnects immediately upon logout or session expiry. Access tokens are never placed in query strings or URLs.

## Handshake Authentication & Security Enforcement

Every incoming Socket.IO handshake executes `io.use(...)` before admitting a connection:

1. **Origin Validation:** Inspects `handshake.headers.origin` against `CORS_ORIGIN` allowlist (required in production; validated whenever present). Untrusted origins are rejected with `CORS_FORBIDDEN`.
2. **Handshake IP Rate Limit:** Consumes `rl:socket:handshake:ip:{ip}` (`20 / 60s` default) via `SocketRateLimiter`. Excess connection attempts are rejected with `RATE_LIMIT_EXCEEDED`.
3. **Bearer Access Token Extraction:** Reads `socket.handshake.auth.token` only (never query params or client-supplied user IDs). Missing tokens are rejected with `UNAUTHORIZED`.
4. **Shared JWT & Revocation Verification:** Reuses `TokenService.verifyAccessToken(token)` — identical to HTTP middleware (`HS256`, `iss`, `aud`, `exp`, plus Redis `auth:revoked:jti:{jti}` and `auth:revoked:user:{userId}` checks). Rejected credentials return `TOKEN_INVALID`, `TOKEN_EXPIRED`, or `TOKEN_REVOKED`.
5. **Verified Identity Binding:** Populates `socket.data.user` (`{ userId, email, displayName, jti, iat, exp }`) and `socket.data.requestId` (`socket.id`) for downstream feature handlers.

## Event Rate Limiting (`socket.use`)

Every connected socket enforces both **per-user** (shared across all active connections for a user) and **per-socket** rate limits on incoming events via `SocketRateLimiter.consumeEvent(userId, socket.id)`:

- **Per-user limit (`rl:socket:user:{userId}`):** `60` events per `10s` (configurable).
- **Per-socket limit (`rl:socket:conn:{socketId}`):** `30` events per `10s` (configurable).
- When exceeded, the server emits `system:error` (`{ code: "RATE_LIMIT_EXCEEDED", message, retryAfterSeconds }`) to the socket and rejects event delivery (`next(new Error('RATE_LIMIT_EXCEEDED'))`).
- In production, if Redis is unreachable, event rate limiting fails closed with `system:error` (`SERVICE_UNAVAILABLE`).

## Implemented System & Lifecycle Events

| Event                    | Direction        | Purpose / Payload                                               |
| ------------------------ | ---------------- | --------------------------------------------------------------- |
| `connection` / `connect` | Built-in         | Authenticated socket established                                |
| `disconnect`             | Built-in         | Socket closed cleanly or dropped                                |
| `connect_error`          | Client           | Handshake rejection or transport failure                        |
| `system:error`           | Server -> Client | `{ code: string, message: string, retryAfterSeconds?: number }` |

## Pending Feature Events

Product-specific event families (`room:*`, `poll:*`, `vote:*`, `chat:*`, `presence:*`) are intentionally **not** exposed yet and will be added on their respective feature branches. Neither Room Management (`feat/room-management`) nor Poll Management (`feat/poll-management`) introduces Socket.IO room or poll events.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [ADR 0010 — Email OTP Delivery & Rate Limiting](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)
