# Voxora API Documentation

This document records the established HTTP API conventions, middleware boundaries, and scaffolded endpoints for **Voxora**.

For complete API standards and security rules, see [PROJECT_SPECIFICATION.md](./PROJECT_SPECIFICATION.md).

## API Conventions

- **Versioning & Prefix:** All HTTP endpoints are mounted under `/api/v1`.
- **Middleware Stack (`backend/src/app.ts`):**
  - Security headers via `helmet`.
  - Explicit CORS allowlist (`CORS_ORIGIN`, rejecting wildcard `*`) with `credentials: true`.
  - Bounded request body parsing (`100kb` JSON and URL-encoded limits).
  - Structured HTTP request logging via `pino-http` with `x-request-id` correlation headers (`backend/src/middleware/requestLogger.ts`).
  - Centralized 404 forwarding (`notFoundHandler`) and centralized error formatting (`errorHandler`).
- **Validation:** Untrusted inputs and startup configuration are validated with Zod.
- **Data Exposure:** Production mode suppresses unexpected internal error details and stack traces in API responses.

## Authentication & Authorization Overview

Authentication endpoints and middleware are **not yet implemented** (explicitly out of scope for scaffolding).

The baseline cross-origin JWT cookie, refresh-token rotation, and CSRF architecture is documented in [ADR 0008](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md), with concrete token-delivery and CSRF mechanics requiring final approval prior to implementing the authentication feature.

## Response and Error Handling Conventions

Standardized helpers in `backend/src/common/responses/apiResponse.ts` enforce uniform JSON envelopes:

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
  "message": "The request could not be completed",
  "error": {
    "code": "VALIDATION_ERROR",
    "details": []
  }
}
```

`error.details` is omitted in production for internal `5xx` errors (`backend/src/middleware/errorHandler.ts`).

## Established Scaffold Endpoints

### `GET /api/v1/health`

- **Purpose:** Application liveness probe confirming the Express server is running.
- **Status Codes:** `200 OK`
- **Response `data`:** `{ status: "ok", service, environment, uptimeSeconds, timestamp }`

### `GET /api/v1/health/ready`

- **Purpose:** Dependency readiness probe verifying live connectivity to MongoDB (via Mongoose `readyState` + `ping()`) and Redis (via `node-redis` `isReady` + `ping()`).
- **Status Codes:**
  - `200 OK` when both MongoDB and Redis report `status: "up"` (`data.status: "ready"`).
  - `503 Service Unavailable` when either dependency reports `"down"` or `"not_configured"` (`data.status: "not_ready"`).

## Feature Endpoint Documentation

**Status: Pending.**

Product endpoints for authentication/sessions, user profiles, notification preferences, rooms, polls, voting, and chat history have not been implemented yet and will be documented here as each feature branch is built.

## Related Documentation

- [Project & Engineering Specification](./PROJECT_SPECIFICATION.md)
- [Architecture Overview](./ARCHITECTURE.md)
- [Socket.IO Events](./SOCKET_EVENTS.md)
- [ADR 0008 — Cross-Origin Auth & CSRF](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md)
