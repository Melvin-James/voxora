# Voxora API Documentation

This document serves as the starting reference for the HTTP REST API conventions of **Voxora**.

For complete API standards, security rules, and architectural guidelines, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## API Conventions

- **Versioning & Prefix:** All HTTP API endpoints use a consistent `/api/v1` prefix.
- **Resource-Oriented Design:** Routes follow resource-oriented naming and appropriate HTTP methods and status codes from a shared constants module.
- **Validation:** All untrusted inputs (route params, query strings, and request bodies) are validated at system boundaries using Zod schemas.
- **Pagination:** List endpoints for growing resources (such as chat history or polls) follow consistent pagination contracts (including cursor-based pagination for chat history).
- **Data Exposure:** Internal database documents must not be returned directly, and stack traces or internal error details must never be exposed in production responses.
- **API Specification:** OpenAPI documentation will be generated and maintained alongside endpoint implementation.

## Authentication & Authorization Overview

- **Token & Cookie Strategy:** Voxora uses short-lived access JWTs paired with longer-lived refresh tokens transported via `HttpOnly`, `Secure` cookies, backed by hashed token storage in MongoDB, refresh-token rotation, and reuse detection.
- **Cross-Origin & CSRF Controls:** Because the frontend (Vercel) and backend (Render) may run on separate domains, Express CORS uses an explicit origin allowlist with `credentials: true`, and cookie-authenticated state-changing endpoints require explicit CSRF protection (the exact cookie/CSRF strategy must be finalized via an ADR before implementation).
- **Server-Side Authorization:** Every protected route derives user identity from the verified server session/token—never from client-supplied user IDs or roles—and enforces room membership, role permissions, and resource ownership on the server.
- **Abuse Protection:** Sensitive endpoints (registration, login, token refresh, password recovery, voting, and chat operations) are protected with rate limiting and request payload size limits.

## Response and Error Handling Conventions

All endpoints follow a standardized success and error response structure handled through centralized response helpers and global error-handling middleware.

Baseline success response shape (subject to documented decision if adapted):

```json
{
  "success": true,
  "message": "Resource retrieved successfully",
  "data": {},
  "meta": {}
}
```

Baseline error response shape (subject to documented decision if adapted):

```json
{
  "success": false,
  "message": "The request could not be completed",
  "error": {
    "code": "VALIDATION_ERROR",
    "details": []
  }
}
```

## Endpoint Documentation

**Status: Pending.**

No HTTP endpoints have been implemented or finalized yet. Endpoint paths, HTTP methods, request/response schemas, status codes, rate limits, and OpenAPI specs will be documented here as each feature module (authentication/sessions, user profile & notification preferences, rooms & memberships, polls & votes, chat history, and health/readiness checks) is designed and approved.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [Socket.IO Events](./SOCKET_EVENTS.md)
