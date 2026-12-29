# 0008: Cross-Origin Authentication and CSRF Strategy

- **Status:** Proposed — Baseline Strategy Defined; Concrete Delivery and CSRF Parameters Require Approval Before Auth Implementation
- **Date:** 2026-12-29

## Context / Problem

Voxora's frontend SPA will be deployed on **Vercel** and its backend API/Socket.IO server on **Render**, which by default reside on different registrable domains (cross-site origins). `docs/PROJECT_SPECIFICATION.md` (Section 8 and Section 22 item 8) mandates JWT authentication with refresh-token rotation and secure cookie transport, while requiring explicit protection against XSS token theft and Cross-Site Request Forgery (CSRF).

## Alternatives Considered

- **Option A — `HttpOnly` Refresh Cookie + In-Memory Short-Lived Access JWT + CSRF Defense for Cookie-Authenticated Endpoints:**
  - Refresh token is stored in an `HttpOnly`, `Secure` cookie (`SameSite=None` if cross-site Vercel/Render domains remain separate, or `SameSite=Lax` if custom subdomains share a registrable domain) and hashed in MongoDB for rotation and reuse detection.
  - Access JWT stays in memory on the client (never `localStorage`) and is sent via `Authorization: Bearer <token>` on API/Socket requests; cookie-using auth endpoints (`/refresh`, `/logout`) enforce CSRF defenses.
- **Option B — Both Access and Refresh Tokens in `HttpOnly` Cookies + Full CSRF Token Enforcement:**
  - Eliminates access token exposure to JS entirely, but requires CSRF token protection on **every** state-changing HTTP endpoint (`POST`, `PUT`, `PATCH`, `DELETE`), careful Socket.IO handshake cookie/origin validation, and is impacted by third-party cookie restrictions if Vercel and Render remain on separate sites.
- **Option C — Storing JWTs in `localStorage`:**
  - Rejected because persistent browser storage exposes long-lived or bearer tokens to any XSS vulnerability (`docs/PROJECT_SPECIFICATION.md`, Section 8.1).

## Decision

Establish the following **baseline authentication and CSRF architecture**, while explicitly deferring concrete token-delivery/CSRF implementation details for approval prior to the auth feature branch:

1. **Refresh tokens** must use `HttpOnly`, `Secure` cookies, store only cryptographic hashes in MongoDB, rotate on every refresh, and revoke the token family upon reuse detection.
2. **CORS and Credentials:** Express and Socket.IO must use an explicit trusted-origin allowlist (no wildcard `*` with credentials) and `credentials: true`.
3. **CSRF Defense:** Any cookie-authenticated state-changing HTTP endpoint must enforce explicit CSRF protection (origin/host validation plus CSRF token or double-submit/synchronizer mechanism); CORS alone is never relied upon for CSRF mitigation.
4. **Socket.IO Handshake:** Socket connections must validate origin and authenticate the handshake server-side without trusting client-supplied identity fields.

### Aspects Requiring Further Approval Before Auth Implementation

The following decisions cannot be finalized safely until production hosting domains and threat-model trade-offs are approved:

- **Access token transport:** In-memory `Authorization: Bearer` header (Option A) vs. `HttpOnly` cookie for access tokens as well (Option B).
- **Custom same-site domain strategy:** Provisioning custom subdomains under one registrable domain (enabling `SameSite=Lax` first-party cookies) vs. relying on separate Vercel/Render default domains (`SameSite=None; Secure`, subject to browser third-party cookie policies).
- **Exact CSRF pattern:** Synchronizer token, double-submit cookie, or custom-header + `Origin`/`Sec-Fetch-Site` policy paired with the chosen access-token transport.
- **Immediate access-token revocation:** Whether logout/suspension requires Redis-backed `jti` revocation checks on every protected request vs. short access-token TTL + refresh revocation.

## Intended Guarantees and Failure Behavior

- **Intended Guarantees:**
  - Refresh tokens are inaccessible to client-side JavaScript (`HttpOnly`) and never stored in plaintext on the server.
  - Refresh-token replay triggers reuse detection and invalidates the compromised session family.
  - Cross-origin requests from untrusted origins are rejected by CORS, `Origin` checks, and CSRF enforcement.
- **Failure Behavior:**
  - Missing, expired, or invalid credentials fail closed (`401 Unauthorized` on HTTP; rejected handshake/error on Socket.IO).
  - Missing or mismatched CSRF token or untrusted `Origin` on cookie-authenticated mutations fails closed (`403 Forbidden`).
  - If browsers block third-party `SameSite=None` cookies across separate Vercel/Render default domains, silent refresh will fail and require re-authentication unless custom same-site subdomains are configured.
  - Auth endpoints are rate-limited to mitigate brute-force and refresh-flood attacks.

## Consequences and Trade-offs

- **Pros:** Establishes strict server-side identity boundaries, prevents `localStorage` token leakage, and avoids premature security assumptions before domain topology is finalized.
- **Cons / Trade-offs:** Leaves the auth feature blocked on an explicit domain/CSRF sign-off; cross-site cookies on default Vercel/Render domains may require custom domains in production for reliable mobile/Safari behavior.

## Implementation Implications

- During scaffolding, implement **zero** auth endpoints, JWT logic, or bypasses; only configure explicit CORS origin parsing, cookie/credential readiness, centralized error types, and Socket.IO initialization boundaries.
- Before starting the authentication feature branch, finalize the pending options above in a follow-up ADR or update to this record.
