# 0008: Cross-Origin Authentication and CSRF Strategy

- **Status:** Accepted
- **Date:** 2026-12-30

## Context / Problem

Voxora's frontend SPA will be deployed on **Vercel** and its backend API/Socket.IO server on **Render**, which by default reside on separate registrable domains (cross-site origins). `docs/PROJECT_SPECIFICATION.md` (Section 8 and Section 22 item 8) mandates JWT authentication with refresh-token rotation and secure cookie transport, while requiring explicit protection against XSS token theft and Cross-Site Request Forgery (CSRF).

## Alternatives Considered

- **Option A — `HttpOnly` Refresh Cookie + In-Memory Short-Lived Access JWT + Signed `HttpOnly` CSRF Cookie + `X-CSRF-Token` Header + Strict Origin Validation:**
  - Refresh token (`voxora_refresh`) is stored in an `HttpOnly` cookie (`SameSite=None; Secure` in production for cross-site Vercel/Render, or configurable `SameSite=Lax` when custom same-site subdomains are used, and `SameSite=Lax` in local `http://localhost` development). Only an HMAC-SHA256 hash of the refresh token is stored in MongoDB for rotation and reuse detection.
  - Access JWT (15-minute TTL, HS256, `sub`, `jti`, `iss`, `aud`, `iat`, `exp`) stays in frontend application memory only (never `localStorage`, `sessionStorage`, or IndexedDB) and is sent via `Authorization: Bearer <token>` on HTTP requests and `auth: { token }` on Socket.IO handshakes.
  - Because browser JavaScript on `*.vercel.app` cannot read cookies set by `*.onrender.com` via `document.cookie`, and page refreshes clear in-memory state, `GET /api/v1/auth/csrf` (alongside `/login`, `/verify-email`, and `/refresh`) issues a random `csrfToken` paired with an HMAC-signed `HttpOnly` `voxora_csrf` cookie, returning `{ csrfToken }` only over explicit allowlisted CORS responses. Cookie-authenticated mutating endpoints (`/refresh`, `/logout`, `/logout-all`) enforce strict `Origin`/`Referer` allowlisting and constant-time verification between `X-CSRF-Token` and the `voxora_csrf` cookie.
  - Immediate revocation is enforced in Redis via `auth:revoked:jti:{jti}` (on `logout`) and `auth:revoked:user:{userId}` cutoff timestamps (on `logout-all`) with TTL matching the access token lifetime.
- **Option B — Both Access and Refresh Tokens in `HttpOnly` Cookies + Full CSRF Token Enforcement:**
  - Eliminates access-token JS visibility entirely, but requires CSRF tokens on every state-changing HTTP endpoint across the whole API, complicates Socket.IO handshake cookie propagation across cross-origin domains, and exposes every API mutation to third-party cookie restrictions.
- **Option C — Storing JWTs in `localStorage`:**
  - Rejected because persistent browser storage exposes bearer/refresh credentials to any XSS payload (`docs/PROJECT_SPECIFICATION.md`, Section 8.1).

## Decision

Adopt **Option A** as Voxora's authentication, session, and CSRF architecture:

1. **Access Tokens & `authVersion` Validation:** Short-lived JWTs (`15m` default, `HS256` with `>= 32`-byte secret) include a non-negative integer `authVersion` claim alongside `sub`, `jti`, `iss`, `aud`, `iat`, and `exp`. Central `TokenService.verifyAccessToken` validates signature, algorithm, `iss`, `aud`, `exp`, integer `authVersion >= 0` (`TOKEN_INVALID` if missing/malformed), Redis `jti`/user-level revocation, and exact equality against the user's authoritative `authVersion` in MongoDB via `AuthVersionReader` (failing closed with `503` on reader error and `401 TOKEN_REVOKED` on mismatch or missing/inactive user). `authVersion` is never cached in potentially stale stores and never exposed in public user DTOs.
2. **Refresh Tokens, Rotation & Version Binding:** `256`-bit CSPRNG opaque refresh tokens (`7d` default), stored as HMAC-SHA256 hashes in MongoDB `refresh_sessions` with `familyId` tracking and the user snapshot's `authVersion` (`0` default; legacy users without the field are normalized to `0`). `login` / `verifyEmail` bind new sessions and access tokens to the exact user snapshot whose password/OTP succeeded (never re-fetching after password verification). Every `POST /api/v1/auth/refresh` compares `session.authVersion` against the authoritative user `authVersion` both before and after atomic rotation, preserves `existingSession.authVersion` on replacement sessions/JWTs without upgrading it, and detects token reuse by revoking the entire session family.
3. **Cookie Configuration:** `voxora_refresh` (`HttpOnly`, `Path=/api/v1/auth`) and `voxora_csrf` (`HttpOnly`, `Path=/api/v1/auth`) use `Secure: true; SameSite=None` in production by default (overridable via `COOKIE_SAME_SITE` and `COOKIE_DOMAIN` for custom same-site subdomains) and `Secure: false; SameSite=Lax` in local HTTP development.
4. **Cross-Origin CSRF Defense:** `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, and `POST /api/v1/auth/logout-all` validate both:
   - `Origin` (or `Referer` fallback when `Origin` is absent) against the explicit `CORS_ORIGIN` allowlist (failing closed with `403 CSRF_FORBIDDEN`).
   - Constant-time HMAC match between the `X-CSRF-Token` request header and the `HttpOnly` `voxora_csrf` cookie.
5. **Logout & Revocation:** `logout` revokes the current refresh session, blacklists the current access `jti` in Redis, and clears cookies idempotently. `logout-all` revokes all active refresh sessions for the user, records a Redis user-cutoff timestamp so existing access tokens across all devices fail immediately, and clears cookies.
6. **Socket.IO Handshake:** Both HTTP authentication (`authenticateHttp`) and Socket.IO handshakes (`createSocketServer`) invoke the same `TokenService.verifyAccessToken` implementation, validating trusted origins, Redis revocation, and authoritative `authVersion` checks while rejecting missing, expired, malformed, outdated, or revoked credentials.

## Reasons and Trade-offs

- **Pros:**
  - Keeps bearer tokens out of `localStorage`/`sessionStorage`, mitigates XSS impact with short 15m lifetimes and immediate Redis revocation on logout/logout-all, and solves cross-origin Vercel/Render CSRF cleanly without relying on cross-domain `document.cookie` reads.
  - Configurable `COOKIE_SAME_SITE` / `COOKIE_DOMAIN` enables effortless migration to first-party `SameSite=Lax` cookies once custom subdomains under a single registrable domain are provisioned.
- **Cons / Trade-offs:**
  - Requires one extra `GET /api/v1/auth/csrf` round-trip when restoring a session after a browser refresh (if no CSRF token is currently in memory).
  - If Vercel and Render remain on separate registrable domains (`*.vercel.app` and `*.onrender.com`), strict browser third-party cookie blocking (e.g., Safari ITP) may block `SameSite=None` cookies, requiring custom same-site subdomains in production for maximum browser reliability.

## Consequences

- `backend/src/config/env.ts` validates `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_HMAC_SECRET`, `CSRF_HMAC_SECRET`, `COOKIE_SAME_SITE`, and optional `COOKIE_DOMAIN`.
- `backend/src/modules/auth/` implements token generation/verification, atomic refresh rotation with reuse detection, Redis `jti`/user revocation, and CSRF middleware.
- `frontend/src/features/auth/` stores `accessToken` and `csrfToken` only in non-persisted Redux memory, implements an async refresh mutex in `baseApi`, and connects Socket.IO only while authenticated.
