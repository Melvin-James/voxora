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

## Implemented System, Room, Voting & Chat Events

| Event                    | Direction        | Purpose / Payload & Authorization                                                                                                                                          |
| ------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection` / `connect` | Built-in         | Authenticated socket established (socket automatically joins internal `user:{userId}` control channel for multi-tab eviction)                                              |
| `disconnect`             | Built-in         | Socket closed cleanly or dropped (`disconnecting` cleans up joined rooms' presence & typing state)                                                                         |
| `connect_error`          | Client           | Handshake rejection or transport failure                                                                                                                                   |
| `system:error`           | Server -> Client | `{ code: string, message: string, retryAfterSeconds?: number }`                                                                                                            |
| `room:join`              | Client -> Server | `{ roomId: string }` with optional ack `{ ok: true, roomId } \| { ok: false, error }`. Joins `room:{roomId}`, updates multi-tab presence, and sends active presence/typing |
| `room:leave`             | Client -> Server | `{ roomId: string }` with optional ack. Leaves `room:{roomId}` cleanly and updates room presence/typing                                                                    |
| `room:error`             | Server -> Client | `{ code: string, message: string, roomId?: string }` on invalid payload, unauthorized room join/typing, or live eviction                                                   |
| `poll:results:updated`   | Server -> Client | Authoritative aggregate snapshot `{ pollId, roomId, status, resultVersion, totalVotes, options: [{ optionId, text, votes, percentage }], updatedAt }`                      |
| `chat:message:send`      | Client -> Server | `{ roomId, content, clientMessageId }` with ack `SocketChatAck<ChatMessage>` (`ok: true, data` or `ok: false, error`). Enforces Zod, membership & `rl:chat:send:user`      |
| `chat:message:new`       | Server -> Client | `{ message: ChatMessage }` broadcast to `room:{roomId}` after MongoDB persistence (suppressed on idempotent retry)                                                         |
| `chat:message:edit`      | Client -> Server | `{ roomId, messageId, content }` with ack `SocketChatAck<ChatMessage>`. Author-only, rejects deleted messages (`CHAT_MESSAGE_DELETED`)                                     |
| `chat:message:updated`   | Server -> Client | `{ message: ChatMessage }` broadcast to `room:{roomId}` after successful persistence (triggered by both HTTP & Socket edits)                                               |
| `chat:message:delete`    | Client -> Server | `{ roomId, messageId }` with ack `SocketChatAck<ChatMessage>`. Author-only soft delete                                                                                     |
| `chat:message:deleted`   | Server -> Client | `{ roomId, messageId, deletedAt }` broadcast to `room:{roomId}` after soft delete (never contains original content)                                                        |
| `chat:typing:start`      | Client -> Server | `{ roomId }` — verifies `room:{roomId}` membership; server-throttled (`1500ms`) with `5000ms` TTL                                                                          |
| `chat:typing:stop`       | Client -> Server | `{ roomId }` — clears sender socket's typing entry and notifies room members if state changed                                                                              |
| `chat:typing:update`     | Server -> Client | `{ roomId, typingUsers: Array<{ userId, displayName }> }` emitted per socket excluding recipient's own `userId`                                                            |
| `chat:presence:update`   | Server -> Client | `{ roomId, onlineCount, users: Array<{ userId, displayName }> }` deduplicated by `userId` across multiple browser tabs                                                     |

### Realtime Delivery, Visibility, Idempotency & Multi-Tab Lifecycle

- **Poll Visibility Enforcement (`poll:results:updated`):**
  - On `status === 'closed'`, the server broadcasts to `room:{roomId}` so all connected members see final results.
  - On `status === 'active'`, `createSocketPollRealtimePublisher` resolves room sockets via `io.in(roomChannel).fetchSockets()` and emits **only** to sockets whose authenticated `user.id` is either the room `ownerId` or in the durable MongoDB `votedUserIds` set (`VoteRepository.findVotedUserIdsForPoll`). Unentitled active non-voters never receive live aggregate counts over WebSockets.
- **Chat Idempotency & Client Deduplication:** `chat:message:send` shares `ChatService.sendMessage` with HTTP `POST`. Concurrent or retried sends with the same `(roomId, senderId, clientMessageId)` return `{ ok: true, data: originalMessage }` via ack without emitting a second `chat:message:new`. Frontend RTK Query cache updaters deduplicate by both `id` and `clientMessageId`, eliminating duplicate optimistic/ack/broadcast renders.
- **Typing Indicators & Auto-Expiry:** Redis ZSET + Hash Lua scripts maintain `1500ms` server-side broadcast throttling and `5000ms` TTLs, supplemented by unref'd single-instance server timers (`ChatPresenceTypingService`) so abandoned typing indicators clear cleanly across connected tabs. Client typing excludes self on both server and client.
- **Presence & Member Eviction:** Redis `voxora:room:{roomId}:presence:sockets` maps individual `socketId`s so closing one browser tab leaves a user online while another tab remains connected. Leaving a room via HTTP `DELETE /api/v1/rooms/:roomId/membership/me` triggers `evictUserFromRoomSockets`, emitting `room:error` (`ROOM_ACCESS_DENIED`), removing all `user:{userId}` tabs from `room:{roomId}`, clearing typing/presence state, and broadcasting updated presence/typing. Note: automatic typing expiry timers assume single-instance backend deployment (`docs/PROJECT_SPECIFICATION.md` Section 14.1).
- **Reconnect Recovery:** On `disconnect` -> `connect`, clients re-emit `room:join` (re-validating server membership) and invalidate active `Polls` and `ChatMessages` tags to catch missed updates cleanly.

## Pending Feature Events

Notification preference events (`notifications:*`) remain unexposed pending their feature branch.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [API Documentation](./API_DOCUMENTATION.md)
- [ADR 0010 — Email OTP Delivery & Rate Limiting](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)
