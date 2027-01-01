# Voxora API Documentation

This document records the HTTP API conventions, middleware boundaries, authentication contracts, and endpoints for **Voxora**.

For complete API standards and security rules, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## API Conventions

- **Versioning & Prefix:** All HTTP endpoints are mounted under `/api/v1`.
- **Middleware Stack (`backend/src/app.ts`):**
  - Disabled `X-Powered-By` and configurable `trust proxy` (`TRUST_PROXY`).
  - Security headers via `helmet`.
  - Explicit CORS allowlist (`CORS_ORIGIN`, rejecting wildcard `*`) with `credentials: true`.
  - Bounded request body parsing (`100kb` JSON and URL-encoded limits) and `cookie-parser`.
  - Structured HTTP request logging via `pino-http` with `x-request-id` correlation headers and sensitive field/OTP/credential redaction (`backend/src/infrastructure/logger/logger.ts`).
  - Reusable Zod request validation (`backend/src/common/validation/validateRequest.ts`) using strict schemas and storing parsed DTOs on `res.locals.validated`.
  - Centralized 404 forwarding (`notFoundHandler`) and centralized error formatting (`errorHandler`, automatically attaching `Retry-After` on `429` responses).
- **Validation & DTOs:** Untrusted inputs (`body`, `params`, `query`) and startup configuration are validated with Zod; controllers consume validated Request DTOs and return explicit Response DTOs (`ApiSuccessResponseDto<T>`, `ApiErrorResponseDto`, `UserResponseDto`, `AuthSessionResponseDto`, `RegisterResponseDto`, etc.).
- **Data Exposure:** Production mode suppresses unexpected internal error details and stack traces; OTP values, password hashes, refresh token hashes, and email API credentials are never returned or logged.

## Authentication, CSRF, Cookies & Rate Limiting

- **Access Token:** Short-lived JWT (`15m` default, `HS256`, claims `sub`, `jti`, `iss`, `aud`, `iat`, `exp`, `iatMs`) held in frontend memory only and sent via `Authorization: Bearer <token>`. Verified on protected routes and immediately checked against Redis `jti`/user-cutoff revocation.
- **Refresh Cookie (`voxora_refresh`):** `256`-bit CSPRNG opaque token (`7d` default) stored only as an HMAC-SHA256 hash in MongoDB `refresh_sessions`. Cookie flags: `HttpOnly`, `Path=/api/v1/auth`, `SameSite=Lax` + `Secure=false` in local HTTP dev, `SameSite=None; Secure=true` in production by default (configurable via `COOKIE_SAME_SITE` and `COOKIE_DOMAIN`).
- **CSRF Cookie (`voxora_csrf`) & Header (`X-CSRF-Token`):** Issued by `GET /api/v1/auth/csrf` and rotated on `/verify-email`, `/login`, and `/refresh`. Cookie-authenticated mutating routes (`POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`) require both:
  1. Trusted `Origin` (or `Referer` fallback) matching `CORS_ORIGIN` (required in production; validated whenever present in all environments).
  2. Constant-time match between `X-CSRF-Token` request header and the HMAC-signed `HttpOnly` `voxora_csrf` cookie.
- **Rate Limiting:** Redis-backed (`node-redis` atomic Lua script over Upstash Redis) enforcing IP and normalized-email buckets, setting `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and `Retry-After` on `429 RATE_LIMIT_EXCEEDED`. Fails closed (`503 SERVICE_UNAVAILABLE`) in production when Redis is unreachable (see [ADR 0010](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)).

## Response and Error Handling Conventions

Success response shape:

```json
{
  "success": true,
  "message": "Service is healthy",
  "data": {}
}
```

Error response shape:

```json
{
  "success": false,
  "message": "Request validation failed",
  "error": {
    "code": "VALIDATION_ERROR",
    "details": [
      {
        "location": "body",
        "path": "email",
        "message": "Enter a valid email address"
      }
    ]
  }
}
```

## Health Endpoints

### `GET /api/v1/health` and `GET /api/v1/health/live`

- **Purpose:** Application liveness probes (`200 OK`) returning `HealthLivenessResponseDto` (`{ status: "ok", service, environment, uptimeSeconds, timestamp }`).

### `GET /api/v1/health/ready`

- **Purpose:** Dependency readiness probe verifying MongoDB and Redis (`200 OK` when both are `"up"`, `503 Service Unavailable` otherwise).

## Authentication & Email OTP Endpoints (`/api/v1/auth`)

### `GET /api/v1/auth/csrf`

- **Purpose:** Issues a fresh CSRF token pair (`HttpOnly` signed `voxora_csrf` cookie + `{ csrfToken }` JSON body) over CORS-allowlisted origins.
- **Auth / Rate Limit:** Public; IP rate-limited (`30 / 15m` default).
- **Status Codes:** `200 OK`, `429 Too Many Requests` (`Retry-After`).

### `POST /api/v1/auth/register`

- **Purpose:** Validates registration payload, creates/updates a pending unverified user (`emailVerified: false`) in MongoDB, generates a 6-digit CSPRNG OTP (`10m` TTL), stores its HMAC-SHA256 hash in Redis (`voxora:auth:otp:{userId}`), and sends the verification email via Brevo Transactional Email HTTPS API. **Never** establishes an authenticated session or exposes the OTP. Rolls back newly created pending user state if Redis storage or email delivery fails.
- **Request Body (`RegisterRequestDto`):** `{ displayName, email, password, confirmPassword }`
  - `displayName`: 2–50 trimmed chars
  - `email`: valid email, max 254 chars, normalized lowercase
  - `password`: 8–128 chars with >=1 uppercase, >=1 lowercase, >=1 digit, >=1 special char
  - `confirmPassword`: must match `password`
- **Response (`201 Created`, `RegisterResponseDto`):** `{ email, maskedEmail, expiresInSeconds, resendCooldownSeconds }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `409 EMAIL_ALREADY_REGISTERED` (verified email exists), `429 RATE_LIMIT_EXCEEDED` / `OTP_RESEND_COOLDOWN`, `503 EMAIL_DELIVERY_FAILED` / `SERVICE_UNAVAILABLE`.

### `POST /api/v1/auth/verify-email`

- **Purpose:** Atomically verifies and consumes/deletes the 6-digit OTP in Redis via Lua script (enforcing expiry and max 5 attempts, deleting immediately on success or lockout), marks the user `emailVerified: true` / `status: "active"` in MongoDB, establishes a `refresh_sessions` family, and issues access + CSRF + refresh cookies. If MongoDB activation fails after Redis OTP consumption, clears resend cooldown and returns `503 SERVICE_UNAVAILABLE` so the user can recover immediately via `/resend-verification` without OTP reuse; if activation succeeded before session creation failed, returns `503 SERVICE_UNAVAILABLE` guiding the user to `/login`.
- **Request Body (`VerifyEmailRequestDto`):** `{ email, otp }` (`otp`: 6-digit string `/^\d{6}$/`)
- **Response (`200 OK`, `AuthSessionResponseDto`):** `{ user: UserResponseDto, accessToken, csrfToken }` + `Set-Cookie: voxora_refresh`, `voxora_csrf`.
- **Error Statuses:** `400 VALIDATION_ERROR` / `OTP_INVALID` / `OTP_EXPIRED`, `403 ACCOUNT_SUSPENDED`, `409 CONFLICT` (already verified), `429 OTP_ATTEMPTS_EXCEEDED` / `RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `POST /api/v1/auth/resend-verification`

- **Purpose:** Issues a new 6-digit OTP (atomically replacing the prior Redis challenge, resetting attempts and `600s` TTL) subject to a 60s cooldown and max 5 resends. Returns a generic `200 OK` message for unknown or already-verified emails without sending mail (anti-enumeration). If Brevo email delivery fails, performs compare-and-swap restoration of the prior usable challenge (or removes the unsent challenge) so the user is never left with an unsent OTP.
- **Request Body (`ResendVerificationRequestDto`):** `{ email }`
- **Response (`200 OK`, `ResendVerificationResponseDto`):** `{ sent: true, resendCooldownSeconds }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `429 OTP_RESEND_COOLDOWN` / `OTP_RESEND_LIMIT_EXCEEDED` / `RATE_LIMIT_EXCEEDED` (with `Retry-After`), `503 EMAIL_DELIVERY_FAILED` / `SERVICE_UNAVAILABLE`.

### `POST /api/v1/auth/reset-password` and Password Recovery Endpoints

#### `POST /api/v1/auth/forgot-password`

- **Purpose:** Initiates password recovery by normalizing email, resolving a verified active account server-side, generating a 6-digit CSPRNG OTP (`purpose: 'password_reset'`, `600s` TTL), storing its HMAC-SHA256 hash in Redis (`voxora:auth:otp:password_reset:{userId}`), and emailing the code via Brevo Transactional Email HTTPS API (`Password reset for Voxora`). Returns the identical `202 Accepted` envelope for existing, nonexistent, unverified, and suspended emails without leaking `sent`, `maskedEmail`, user ID, or account status (anti-enumeration). Cleans up newly issued challenges if email delivery fails (`503`).
- **Auth / Rate Limit:** Public (no CSRF/session required); distinct Redis scopes `rl:auth:forgot-password:ip:*` (`5 / 15m` default) and `rl:auth:forgot-password:email:*` (`3 / 15m` default).
- **Request Body (`ForgotPasswordRequestDto`):** `{ email }`
- **Response (`202 Accepted`, `ForgotPasswordResponseDto`):** `{ expiresInSeconds, resendCooldownSeconds }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `429 OTP_RESEND_COOLDOWN` / `OTP_RESEND_LIMIT_EXCEEDED` / `RATE_LIMIT_EXCEEDED` (with `Retry-After`), `503 EMAIL_DELIVERY_FAILED` / `SERVICE_UNAVAILABLE`.

#### `POST /api/v1/auth/verify-password-reset-otp`

- **Purpose:** Atomically verifies and consumes the `password_reset` OTP for a verified active user via `OtpStore.verifyAndConsume`, then issues a single-use `256`-bit opaque `resetToken` (`300s` TTL, stored as SHA-256 hash in Redis at `voxora:auth:password-reset:grant:{userId}`). Returns `400 OTP_INVALID` for nonexistent, unverified, or suspended accounts to prevent enumeration. Never establishes an authenticated session or returns access/refresh tokens.
- **Auth / Rate Limit:** Public; distinct Redis scopes `rl:auth:verify-password-reset-otp:ip:*` (`20 / 15m` default) and `rl:auth:verify-password-reset-otp:email:*` (`10 / 15m` default).
- **Request Body (`VerifyPasswordResetOtpRequestDto`):** `{ email, otp }`
- **Response (`200 OK`, `VerifyPasswordResetOtpResponseDto`):** `{ resetToken, expiresInSeconds }`
- **Error Statuses:** `400 VALIDATION_ERROR` / `OTP_INVALID` / `OTP_EXPIRED`, `429 OTP_ATTEMPTS_EXCEEDED` / `RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

#### `POST /api/v1/auth/resend-password-reset-otp`

- **Purpose:** Replaces the active `password_reset` OTP challenge (`attempts = 0`, `600s` TTL) subject to independent `60s` cooldown and `5` max resends, sending a new OTP via Brevo HTTPS API and restoring prior valid state on email delivery failure. Returns identical `202 Accepted` body for nonexistent, unverified, or suspended emails.
- **Auth / Rate Limit:** Public; distinct Redis scopes `rl:auth:resend-password-reset-otp:ip:*` (`5 / 15m` default) and `rl:auth:resend-password-reset-otp:email:*` (`3 / 15m` default).
- **Request Body (`ResendPasswordResetOtpRequestDto`):** `{ email }`
- **Response (`202 Accepted`, `ForgotPasswordResponseDto`):** `{ expiresInSeconds, resendCooldownSeconds }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `429 OTP_RESEND_COOLDOWN` / `OTP_RESEND_LIMIT_EXCEEDED` / `RATE_LIMIT_EXCEEDED`, `503 EMAIL_DELIVERY_FAILED` / `SERVICE_UNAVAILABLE`.

#### `POST /api/v1/auth/reset-password`

- **Purpose:** Validates email, password policy (`8–128` chars, upper/lower/digit/special), and matching `confirmPassword`; resolves the active verified user; atomically consumes and deletes the single-use Redis `resetToken` grant before performing Argon2id hashing; atomically updates `passwordHash` and increments `authVersion` in a single guarded MongoDB write (`{ _id, emailVerified: true, status: 'active' }`); clears remaining `password_reset` OTP/grant state; and performs defense-in-depth revocation of existing MongoDB `refresh_sessions` and Redis access tokens (`auth:revoked:user:{userId}`). Incremented `authVersion` immediately renders all prior access tokens and refresh sessions unusable even if defense-in-depth cleanup encounters a transient store error. Does not issue a new session (user must sign in fresh).
- **Auth / Rate Limit:** Public (authorized by single-use `resetToken`); distinct Redis scopes `rl:auth:reset-password:ip:*` (`10 / 15m` default) and `rl:auth:reset-password:email:*` (`5 / 15m` default).
- **Request Body (`ResetPasswordRequestDto`):** `{ email, resetToken, password, confirmPassword }`
- **Response (`200 OK`, `ResetPasswordResponseDto`):** `{ reset: true }`
- **Error Statuses:** `400 VALIDATION_ERROR` / `RESET_TOKEN_INVALID` / `RESET_TOKEN_EXPIRED`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE` (Redis unavailable during grant consumption or MongoDB unavailable during password update before `authVersion` increment).

### `POST /api/v1/auth/login`

- **Purpose:** Verifies credentials for a verified account (using Argon2id + dummy timing equalization) and issues a fresh session.
- **Request Body (`LoginRequestDto`):** `{ email, password }`
- **Response (`200 OK`, `AuthSessionResponseDto`):** `{ user, accessToken, csrfToken }` + `Set-Cookie: voxora_refresh`, `voxora_csrf`.
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` (never reveals whether email or password was wrong), `403 EMAIL_NOT_VERIFIED` (only when credentials match an unverified account, returning `{ email, maskedEmail }` details for redirect to verification), `403 ACCOUNT_SUSPENDED`, `429 RATE_LIMIT_EXCEEDED`.

### `POST /api/v1/auth/refresh`

- **Purpose:** Validates CSRF + `Origin` + `voxora_refresh` cookie, verifies the stored session's `authVersion` against the user's authoritative `authVersion` both before and after atomic rotation (preserving the original `authVersion` on the replacement session without upgrading it), detects reuse of already-rotated tokens (revoking the entire family), and returns a fresh access token, CSRF token, and rotated cookies. Clears cookies on failure.
- **Headers / Cookies Required:** `Origin` (production), `X-CSRF-Token`, `Cookie: voxora_refresh=...; voxora_csrf=...`
- **Response (`200 OK`, `AuthSessionResponseDto`):** `{ user, accessToken, csrfToken }` + rotated cookies.
- **Error Statuses:** `401 TOKEN_INVALID` / `TOKEN_EXPIRED` / `TOKEN_REVOKED` / `REFRESH_TOKEN_REUSED`, `403 CSRF_FORBIDDEN`, `429 RATE_LIMIT_EXCEEDED`.

### `POST /api/v1/auth/logout`

- **Purpose:** Idempotently revokes the current refresh session (if cookie present), blacklists the current Bearer `jti` in Redis (if valid Bearer header present), and clears auth cookies.
- **Headers / Cookies Required:** `Origin` (production), `X-CSRF-Token`, `Cookie: voxora_csrf=...` (plus optional `voxora_refresh` & `Authorization: Bearer ...`)
- **Response (`200 OK`, `LogoutResponseDto`):** `{ loggedOut: true }`

### `POST /api/v1/auth/logout-all`

- **Purpose:** Revokes all active refresh sessions for the authenticated user, records a Redis user-cutoff timestamp (`auth:revoked:user:{userId}`) + current `jti` so all existing access tokens across all devices fail immediately, and clears cookies.
- **Headers / Cookies Required:** `Authorization: Bearer <token>`, `Origin` (production), `X-CSRF-Token`, `Cookie: voxora_csrf=...`
- **Response (`200 OK`, `LogoutAllResponseDto`):** `{ revokedCount }`

### `GET /api/v1/auth/me`

- **Purpose:** Returns the authenticated user's safe `UserResponseDto` derived strictly from the verified Bearer JWT.
- **Headers Required:** `Authorization: Bearer <token>`
- **Response (`200 OK`, `MeResponseDto`):** `{ user: UserResponseDto }`
- **Error Statuses:** `401 UNAUTHORIZED` / `TOKEN_INVALID` / `TOKEN_EXPIRED` / `TOKEN_REVOKED`, `429 RATE_LIMIT_EXCEEDED`.

## Room Management Endpoints (`/api/v1/rooms`)

All Room endpoints require an authenticated, verified, active user (`Authorization: Bearer <token>` verified through `TokenService.verifyAccessToken` with `authVersion` enforcement). Client-supplied user IDs or roles are never accepted, and room detail/leave access verifies server-side membership before exposing any room data.

### `POST /api/v1/rooms`

- **Purpose:** Creates a new persistent room with a backend-generated CSPRNG code (`VX-XXXXXX`, unambiguous uppercase alphabet) and inserts the creator into `room_members` as `'owner'` inside a MongoDB multi-document transaction ([ADR 0013](./ADR/0013-room-membership-transactions-and-owner-leave-strategy.md)). Retries unique code collisions up to 5 times.
- **Auth / Rate Limit:** Authenticated verified Bearer user; Redis scopes `rl:rooms:create:ip:*` (`20 / 15m` default) and `rl:rooms:create:user:*` (`10 / 15m` default).
- **Request Body (`CreateRoomRequestDto`):** `{ name, description? }`
  - `name`: required trimmed string, `2–80` characters
  - `description`: optional trimmed string or `null`, up to `400` characters (empty trimmed strings normalize to `null`)
- **Response (`201 Created`, `RoomDetailResponseDto`):** `{ id, name, description, code, owner: { id, displayName }, role: 'owner', memberCount: 1, joinedAt, createdAt, updatedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `429 RATE_LIMIT_EXCEEDED` (with `Retry-After`), `503 ROOM_CODE_GENERATION_FAILED` / `SERVICE_UNAVAILABLE`.

### `GET /api/v1/rooms`

- **Purpose:** Returns all rooms owned or joined by the authenticated user using a single index-backed MongoDB aggregation (`room_members` -> `$lookup rooms` -> projected `$lookup users`) ordered by `joinedAt` descending (zero N+1 queries).
- **Auth / Rate Limit:** Authenticated verified Bearer user; Redis scope `rl:rooms:read:ip:*` (`30 / 15m` default).
- **Response (`200 OK`, `ListMyRoomsResponseDto`):** `{ rooms: RoomSummaryResponseDto[] }`
- **Error Statuses:** `401 UNAUTHORIZED` / `TOKEN_*`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `GET /api/v1/rooms/:roomId`

- **Purpose:** Retrieves full room details for an authenticated member. Non-members and nonexistent room IDs both return `403 ROOM_ACCESS_DENIED` to prevent room existence enumeration.
- **Route Params (`GetRoomParamsDto`):** `{ roomId }` (24-hex ObjectId)
- **Response (`200 OK`, `RoomDetailResponseDto`):** `{ id, name, description, code, owner: { id, displayName }, role, memberCount, joinedAt, createdAt, updatedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `POST /api/v1/rooms/join`

- **Purpose:** Normalizes the submitted room code (case-insensitive whitespace/hyphen normalization into `VX-XXXXXX`), looks up the room via its unique `code` index, and creates a `'member'` membership transactionally (relying on the unique `(roomId, userId)` index and transactional `memberCount` update to prevent duplicate memberships under concurrent requests). Joining an already-joined room is idempotent and returns `200 OK` without creating duplicate records.
- **Auth / Rate Limit:** Authenticated verified Bearer user; Redis scopes `rl:rooms:join:ip:*` (`20 / 15m` default) and `rl:rooms:join:user:*` (`15 / 15m` default).
- **Request Body (`JoinRoomRequestDto`):** `{ code }`
- **Response (`201 Created` when newly joined, `200 OK` when already a member; `JoinRoomResponseDto`):** `{ room: RoomDetailResponseDto, alreadyMember: boolean }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `404 ROOM_NOT_FOUND`, `429 RATE_LIMIT_EXCEEDED` (with `Retry-After`), `503 SERVICE_UNAVAILABLE`.

### `DELETE /api/v1/rooms/:roomId/membership/me`

- **Purpose:** Leaves a room on behalf of the authenticated member only. Regular `'member'` users are removed and `memberCount` is decremented transactionally (`{ deletedRoom: false }`). Room owners (`'owner'`) are rejected with `409 ROOM_OWNER_CANNOT_LEAVE` while any other member remains; when the owner is the sole remaining member (`memberCount === 1`), both the room and owner membership are deleted atomically (`{ deletedRoom: true }`). Repeated requests or non-member calls return `403 ROOM_ACCESS_DENIED`.
- **Route Params (`GetRoomParamsDto`):** `{ roomId }` (24-hex ObjectId)
- **Response (`200 OK`, `LeaveRoomResponseDto`):** `{ roomId, left: true, deletedRoom: boolean }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `409 ROOM_OWNER_CANNOT_LEAVE`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

## Poll Management Endpoints (`/api/v1/rooms/:roomId/polls`)

All Poll Management endpoints require an authenticated, verified, active user (`Authorization: Bearer <token>`) and verify server-side membership via `RoomMembershipReader.findMembershipRole(roomId, userId)`. Client-supplied user IDs, roles, or status values are never trusted. Non-members (and nonexistent rooms) receive `403 ROOM_ACCESS_DENIED`. Non-owner room members may list and inspect room polls but receive `403 FORBIDDEN` on create, draft edit, publish, and close actions.

### `POST /api/v1/rooms/:roomId/polls`

- **Purpose:** Creates a new poll in `'draft'` status inside an existing room owned by the caller. Generates a stable `ObjectId` for each option server-side (`publishedAt: null`, `closedAt: null`).
- **Auth / Rate Limit:** Room `owner` only; Redis scopes `rl:polls:create:ip:*` (`30 / 15m` default) and `rl:polls:create:user:*` (`20 / 15m` default).
- **Route Params (`RoomPollsParamsDto`):** `{ roomId }` (24-hex ObjectId)
- **Request Body (`CreatePollRequestDto`, strict):** `{ question, options }`
  - `question`: required trimmed non-empty string, `1–200` characters
  - `options`: required array of `2–10` trimmed non-empty strings (`1–100` characters each), unique case-insensitively after trimming
- **Response (`201 Created`, `PollResponseDto`):** `{ id, roomId, question, options: [{ id, text }], status: 'draft', createdBy: { id, displayName }, publishedAt: null, closedAt: null, createdAt, updatedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED` / `FORBIDDEN`, `429 RATE_LIMIT_EXCEEDED` (with `Retry-After`), `503 SERVICE_UNAVAILABLE`.

### `GET /api/v1/rooms/:roomId/polls`

- **Purpose:** Lists room polls ordered newest-first (`createdAt` desc, `_id` desc) with optional status filtering and stable cursor pagination.
- **Auth / Rate Limit:** Any room `owner` or `member`; Redis scope `rl:polls:read:ip:*` (`30 / 15m` default).
- **Route Params (`RoomPollsParamsDto`):** `{ roomId }`
- **Query Params (`ListRoomPollsQueryDto`, strict):**
  - `status`: optional `'draft' | 'active' | 'closed'`
  - `limit`: optional integer `1–50` (default `20`)
  - `cursor`: optional opaque `base64url` pagination cursor returned by the prior page
- **Response (`200 OK`, `ListRoomPollsResponseDto`):** `{ polls: PollResponseDto[], pagination: { limit, hasMore, nextCursor } }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `GET /api/v1/rooms/:roomId/polls/:pollId`

- **Purpose:** Retrieves full details for a specific poll belonging to `roomId`. Returns `404 POLL_NOT_FOUND` if the poll does not exist or belongs to a different room.
- **Auth / Rate Limit:** Any room `owner` or `member`; Redis scope `rl:polls:read:ip:*` (`30 / 15m` default).
- **Route Params (`RoomPollItemParamsDto`):** `{ roomId, pollId }` (24-hex ObjectIds)
- **Response (`200 OK`, `PollResponseDto`):** `{ id, roomId, question, options, status, createdBy, publishedAt, closedAt, createdAt, updatedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `404 POLL_NOT_FOUND`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `PATCH /api/v1/rooms/:roomId/polls/:pollId`

- **Purpose:** Edits a `'draft'` poll's `question` and/or `options` atomically using a single conditional update guarded by `{ _id, roomId, status: 'draft' }` (and `'options._id': { $all: retainedIds }` when options with existing IDs are submitted). Preserves submitted existing option IDs verified against that draft poll and allocates fresh `ObjectId`s for newly added options. Active and closed polls are frozen and return `409 POLL_NOT_EDITABLE`.
- **Auth / Rate Limit:** Room `owner` only; Redis scopes `rl:polls:read:ip:*` (`30 / 15m` default) and `rl:polls:mutate:user:*` (`40 / 15m` default).
- **Route Params (`RoomPollItemParamsDto`):** `{ roomId, pollId }`
- **Request Body (`EditPollRequestDto`, strict):** `{ question?, options?: Array<{ id?: string; text: string }> }` (requires at least one of `question` or `options`; rejects duplicate or unknown option IDs and case-insensitive duplicate option text).
- **Response (`200 OK`, `PollResponseDto`):** Updated poll DTO.
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED` / `FORBIDDEN`, `404 POLL_NOT_FOUND`, `409 POLL_NOT_EDITABLE`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `POST /api/v1/rooms/:roomId/polls/:pollId/publish`

- **Purpose:** Atomically transitions a `'draft'` poll with at least 2 options to `'active'` and stamps server-generated `publishedAt`. Rejects active or closed polls with `409 POLL_INVALID_TRANSITION`.
- **Auth / Rate Limit:** Room `owner` only; Redis scopes `rl:polls:read:ip:*` (`30 / 15m` default) and `rl:polls:mutate:user:*` (`40 / 15m` default).
- **Route Params (`RoomPollItemParamsDto`):** `{ roomId, pollId }`
- **Response (`200 OK`, `PollResponseDto`):** Updated active poll DTO (`publishedAt` set, `closedAt: null`).
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED` / `FORBIDDEN`, `404 POLL_NOT_FOUND`, `409 POLL_INVALID_TRANSITION`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `POST /api/v1/rooms/:roomId/polls/:pollId/close`

- **Purpose:** Atomically transitions an `'active'` poll to `'closed'` and stamps server-generated `closedAt`. Closed polls cannot be edited or reopened. Rejects draft or already-closed polls with `409 POLL_INVALID_TRANSITION`.
- **Auth / Rate Limit:** Room `owner` only; Redis scopes `rl:polls:read:ip:*` (`30 / 15m` default) and `rl:polls:mutate:user:*` (`40 / 15m` default).
- **Route Params (`RoomPollItemParamsDto`):** `{ roomId, pollId }`
- **Response (`200 OK`, `PollResponseDto`):** Updated closed poll DTO (`closedAt` set).
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED` / `FORBIDDEN`, `404 POLL_NOT_FOUND`, `409 POLL_INVALID_TRANSITION`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

## Single-Choice Voting & Results Endpoints (`/api/v1/rooms/:roomId/polls/:pollId`)

All voting and results endpoints require an authenticated, verified, active Bearer user (`Authorization: Bearer <token>`) and enforce server-side room membership (`RoomMembershipReader.findMembershipRole`). Results responses enforce the visibility policy server-side:

- **`draft` polls / active non-owner non-voters:** `canViewResults: false`, `hasVoted: false`, `selectedOptionId: null`, `resultVersion: null`, `totalVotes: null`, and every option returns `votes: null, percentage: null`.
- **Active room owners (even before voting) & active voters / closed poll members:** `canViewResults: true` with `resultVersion`, `totalVotes`, and per-option integer `votes` + rounded tenths `percentage`.

### `POST /api/v1/rooms/:roomId/polls/:pollId/votes`

- **Purpose:** Casts a single immutable vote inside a MongoDB ACID transaction (`Poll` active check + `$inc: { eventSequence: 1 }` + `Vote` creation), then updates the Redis results hash via contiguous-sequence Lua (falling back transparently to a single-flight MongoDB snapshot if Redis is stale or unavailable) and broadcasts `poll:results:updated` to entitled sockets.
- **Auth / Rate Limit:** Any room `owner` or `member`; Redis scopes `rl:votes:submit:ip:*` (`120 / 15m` default) and `rl:votes:submit:user:*` (`60 / 15m` default).
- **Route Params (`RoomPollItemParamsDto`):** `{ roomId, pollId }` (24-hex ObjectIds)
- **Request Body (`CastVoteRequestDto`, strict):** `{ optionId }` (24-hex ObjectId belonging to an option of `pollId`)
- **Response (`201 Created`, `CastVoteResponseDto`):** `{ vote: { id, pollId, roomId, optionId, createdAt }, results: PollResultsResponseDto }`
- **Error Statuses:** `400 VALIDATION_ERROR` (malformed IDs or `optionId` not in poll), `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `404 POLL_NOT_FOUND`, `409 POLL_NOT_ACTIVE` (`draft`) / `POLL_CLOSED` (`closed`) / `VOTE_ALREADY_CAST` (duplicate vote), `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `GET /api/v1/rooms/:roomId/polls/:pollId/results`

- **Purpose:** Retrieves poll results (plus the caller's `hasVoted` / `selectedOptionId`) formatted according to the caller's visibility entitlement. Reads the Redis contiguous projection first and verifies completeness / rebuilds authoritatively from MongoDB when missing or behind `poll.eventSequence` (without caching `'draft'` polls in Redis).
- **Auth / Rate Limit:** Any room `owner` or `member`; Redis scope `rl:polls:results:read:ip:*` (`300 / 15m` default).
- **Route Params (`RoomPollItemParamsDto`):** `{ roomId, pollId }` (24-hex ObjectIds)
- **Response (`200 OK`, `PollResultsResponseDto`):** `{ pollId, roomId, status, canViewResults, hasVoted, selectedOptionId, resultVersion, totalVotes, options: [{ optionId, text, votes, percentage }], updatedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `404 POLL_NOT_FOUND`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

## OpenAPI Specification Status (Documentation Gap)

An OpenAPI (`.yaml` / `.json`) machine-readable schema file does **not** currently exist in this repository (`docs/PROJECT_SPECIFICATION.md` Section 12). This Markdown reference and backend Zod DTO contracts remain the authoritative API specification until OpenAPI generation is added in a dedicated documentation task.

## Room Chat Endpoints (`/api/v1/rooms/:roomId/messages`)

All Room Chat endpoints require an authenticated, verified, active Bearer user (`Authorization: Bearer <token>`) and enforce server-side room membership (`RoomMembershipReader.findMembershipRole`). Non-members receive `403 ROOM_ACCESS_DENIED`, and edit/delete actions are strictly author-only (`403 FORBIDDEN`). Client-supplied `senderId` or timestamps are never accepted.

### `POST /api/v1/rooms/:roomId/messages`

- **Purpose:** Persists a new chat message idempotently in MongoDB (`{ roomId, senderId, clientMessageId }` unique index) before clearing sender typing state and broadcasting `chat:message:new` (new creation only) to joined room sockets. Reusing `clientMessageId` for an already-persisted message returns the original message (`200 OK`) without creating a duplicate or re-broadcasting.
- **Auth / Rate Limit:** Any room `owner` or `member`; Redis scopes `rl:chat:send:ip:*` (`60 / 60s` default) and `rl:chat:send:user:*` (`30 / 60s` default, shared with Socket.IO `chat:message:send`).
- **Route Params (`RoomChatParamsDto`):** `{ roomId }` (24-hex ObjectId)
- **Request Body (`SendChatMessageRequestDto`, strict):** `{ content, clientMessageId }`
  - `content`: required trimmed non-empty string, `1–2000` characters
  - `clientMessageId`: required trimmed string (`8–128` chars matching `/^[a-zA-Z0-9:_-]{8,128}$/`)
- **Response (`201 Created` newly created, `200 OK` on idempotent replay; `ChatMessageResponseDto`):** `{ id, roomId, sender: { id, displayName }, content, clientMessageId, deleted, editedAt, deletedAt, createdAt, updatedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `429 RATE_LIMIT_EXCEEDED` (with `Retry-After`), `503 SERVICE_UNAVAILABLE`.

### `GET /api/v1/rooms/:roomId/messages`

- **Purpose:** Retrieves room chat history ordered newest-first (`createdAt` desc, `_id` desc) via stable cursor pagination. Soft-deleted messages preserve their stable `id` with `deleted: true` and `content: null` (never exposing deleted text).
- **Auth / Rate Limit:** Any room `owner` or `member`; Redis scope `rl:chat:read:ip:*` (`120 / 60s` default).
- **Route Params (`RoomChatParamsDto`):** `{ roomId }`
- **Query Params (`ListChatMessagesQueryDto`, strict):**
  - `limit`: optional integer `1–50` (default `30`)
  - `cursor`: optional opaque `base64url` cursor `{ c, i }` returned by the prior page
- **Response (`200 OK`, `ListRoomChatMessagesResponseDto`):** `{ messages: ChatMessageResponseDto[], pagination: { limit, hasMore, nextCursor } }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `PATCH /api/v1/rooms/:roomId/messages/:messageId`

- **Purpose:** Updates an owned, non-deleted message's content atomically (`editedAt` stamped) and broadcasts `chat:message:updated` to room sockets. Rejects edits by non-authors (`403 FORBIDDEN`) and edits targeting soft-deleted messages (`409 CHAT_MESSAGE_DELETED`).
- **Auth / Rate Limit:** Message author (room member) only; Redis scopes `rl:chat:read:ip:*` (`120 / 60s`) and `rl:chat:mutate:user:*` (`30 / 60s`, shared with Socket.IO mutations).
- **Route Params (`RoomChatMessageItemParamsDto`):** `{ roomId, messageId }`
- **Request Body (`EditChatMessageRequestDto`, strict):** `{ content }` (trimmed `1–2000` chars)
- **Response (`200 OK`, `ChatMessageResponseDto`):** Updated message DTO (`editedAt` set).
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED` / `FORBIDDEN`, `404 CHAT_MESSAGE_NOT_FOUND`, `409 CHAT_MESSAGE_DELETED`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

### `DELETE /api/v1/rooms/:roomId/messages/:messageId`

- **Purpose:** Soft-deletes an owned message atomically (`deletedAt` stamped, stored `content` cleared) and broadcasts `chat:message:deleted` (omitting original content) to room sockets when newly deleted. Repeated deletion on an already-deleted message returns `200 OK` idempotently.
- **Auth / Rate Limit:** Message author (room member) only; Redis scopes `rl:chat:read:ip:*` (`120 / 60s`) and `rl:chat:mutate:user:*` (`30 / 60s`).
- **Route Params (`RoomChatMessageItemParamsDto`):** `{ roomId, messageId }`
- **Response (`200 OK`, `ChatMessageResponseDto`):** `{ id, ..., content: null, deleted: true, deletedAt }`
- **Error Statuses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `TOKEN_*`, `403 ROOM_ACCESS_DENIED` / `FORBIDDEN`, `404 CHAT_MESSAGE_NOT_FOUND`, `429 RATE_LIMIT_EXCEEDED`, `503 SERVICE_UNAVAILABLE`.

## Pending Feature Endpoint Documentation

Endpoints for user notification preferences remain pending their feature branch.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [Database Design](./DATABASE_DESIGN.md)
- [Socket.IO Events](./SOCKET_EVENTS.md)
- [ADR 0008 — Cross-Origin Auth & CSRF](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md)
- [ADR 0010 — Email OTP Delivery & Rate Limiting](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)
- [ADR 0011 — Redis Temporary Email OTP Storage](./ADR/0011-redis-temporary-email-otp-storage.md)
- [ADR 0012 — Password Reset OTP Isolation & Grant Strategy](./ADR/0012-password-reset-otp-and-grant-strategy.md)
