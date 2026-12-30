# Voxora Backend

The server-side modular monolith application for **Voxora**, built with Node.js, TypeScript (strict mode), Express 5, Socket.IO, Mongoose, `node-redis`, BullMQ, Zod, and Pino.

For full engineering standards, SOLID rules, and Request/Response DTO contracts, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Expose the versioned HTTP REST API (`/api/v1`) with security headers (`helmet`), configurable `trust proxy`, explicit CORS allowlist (`credentials: true`), bounded body parsing (`100kb`), request ID correlation logging, reusable Zod request validation, and centralized error handling.
- Distinguish application liveness (`/api/v1/health` and `/api/v1/health/live`) from live dependency readiness (`/api/v1/health/ready` probing MongoDB and Redis).
- Provide clean connection and shutdown boundaries for MongoDB Atlas (Mongoose), managed Redis (`node-redis`), BullMQ (via `createNodeRedisClient`), and Socket.IO without requiring external credentials for unit/HTTP integration tests.

## Technology Stack

- **Runtime & HTTP:** Node.js, TypeScript (strict mode), Express 5, Socket.IO
- **Database & Redis:** MongoDB Atlas via **Mongoose** ([ADR 0001](../docs/ADR/0001-mongodb-access-layer-mongoose.md)), managed Redis via **`node-redis`** ([ADR 0002](../docs/ADR/0002-redis-client-node-redis.md)), background jobs via **BullMQ** ([ADR 0003](../docs/ADR/0003-background-job-processing-bullmq.md))
- **Validation, Security & Logging:** Zod, Helmet, CORS, Pino, `pino-http`
- **Quality & Testing:** ESLint, Prettier, Vitest, Supertest — see [ADR 0006](../docs/ADR/0006-backend-testing-vitest-supertest.md)

## Directory & Architecture Overview

```text
backend/
├── src/
│   ├── common/
│   │   ├── constants/      # HTTP status codes, centralized API routes, error codes
│   │   ├── errors/         # AppError and operational HTTP error classes
│   │   ├── responses/      # Standardized sendSuccess / sendError DTO envelopes
│   │   ├── types/          # Shared API DTOs and dependency health types
│   │   └── validation/     # Reusable Zod validateRequest middleware & issue formatter
│   ├── config/             # Zod environment validation (env.ts)
│   ├── database/
│   │   ├── mongodb/        # Mongoose connection, lifecycle logging & ping readiness check
│   │   └── redis/          # node-redis client + ping readiness check
│   ├── infrastructure/
│   │   ├── logger/         # Pino logger with credential/token/URI redaction
│   │   ├── queue/          # BullMQ node-redis clientFactory + queue lifecycle
│   │   └── socket/         # Socket.IO server setup + unauthenticated handshake boundary
│   ├── middleware/         # Request ID logging, 404 forwarding, centralized error handler
│   ├── modules/
│   │   └── health/         # Liveness (/api/v1/health, /live) & readiness (/ready) with DTOs & DI
│   ├── app.ts              # Express app factory (testable without opening a port)
│   └── server.ts           # Startup bootstrap, Socket.IO attach, graceful shutdown
├── tests/
│   ├── integration/        # Express middleware, health, validation, and Socket.IO tests
│   └── unit/               # Env, errorHandler, validateRequest, HealthService, and lifecycle tests
├── .env.example
├── eslint.config.js
├── tsconfig.json
├── tsconfig.build.json
└── vitest.config.ts
```

## Prerequisites

- Node.js `>=22.12.0` and npm `>=10`
- A MongoDB Atlas cluster (or reachable MongoDB connection string) for running the server in `development` or `production`
- A Redis instance when running with `REDIS_URL` configured (optional in `development`; required in `production`)

## Installation

```bash
cd backend
npm install
```

## Environment Configuration

Create `backend/.env` from `backend/.env.example` before starting the server locally (never commit `.env`):

```bash
cd backend
cp .env.example .env
```

| Variable              | Description                                                                        | Example / Default        |
| --------------------- | ---------------------------------------------------------------------------------- | ------------------------ |
| `NODE_ENV`            | Runtime mode (`development`, `test`, `production`)                                 | `development`            |
| `APP_NAME`            | Service identifier in logs and health responses                                    | `voxora-backend`         |
| `HOST`                | Network interface to bind                                                          | `127.0.0.1`              |
| `PORT`                | HTTP server port (`1–65535`, required)                                             | `4000`                   |
| `LOG_LEVEL`           | Pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`)      | `info`                   |
| `SHUTDOWN_TIMEOUT_MS` | Graceful shutdown force-exit timeout in ms (`500–60000`)                           | `10000`                  |
| `TRUST_PROXY`         | Express `trust proxy` setting (`true`, `false`, or hop count integer)              | `false`                  |
| `CORS_ORIGIN`         | Comma-separated allowed `http`/`https` origins (required, no `*`)                  | `http://localhost:5173`  |
| `MONGODB_URI`         | MongoDB Atlas URI (required in `development` and `production`; optional in `test`) | `mongodb+srv://...`      |
| `REDIS_URL`           | Redis URI (required in `production`; optional in `development` and `test`)         | `redis://127.0.0.1:6379` |

Startup validation (`src/config/env.ts`) parses variables once at startup and throws an explicit `EnvValidationError` identifying missing or invalid keys without exposing secret values.

### Configuring MongoDB Atlas

1. In MongoDB Atlas, create a cluster and database user with least-privilege read/write access to your development database (e.g., `voxora_dev`).
2. Add your current development IP address (or trusted deployment egress IPs) to the Atlas Network Access allowlist.
3. Copy the MongoDB Node.js SRV connection string from Atlas and set `MONGODB_URI` in `backend/.env` with your real username, password, and cluster host.
4. If `REDIS_URL` is not yet configured in local development, leave it unset/commented in `backend/.env` so startup does not attempt to connect to a nonexistent local Redis daemon; if set, startup will connect to Redis and fail if unreachable.

> **Important:** MongoDB connectivity is required for server startup in `development` and `production`. Startup does **not** fall back to an in-memory database or silently swallow connection errors.

## Starting, Testing, and Building

- **Development server:** `npm run dev` (runs `tsx watch --env-file-if-exists=.env src/server.ts`)
- **Production build:** `npm run build` (compiles TypeScript to `dist/` via `tsconfig.build.json`)
- **Production start:** `npm start` (runs `node --env-file-if-exists=.env dist/server.js`)
- **Tests:** `npm run test` (or `npm run test:watch`) — uses injected/mocked dependencies and requires no live database credentials
- **Type check:** `npm run typecheck`
- **Lint:** `npm run lint`
- **Formatting:** `npm run format:check` / `npm run format`

## Health-Check Endpoints

- **`GET /api/v1/health`** (preserved compatibility alias) and **`GET /api/v1/health/live`**:
  - Reports process liveness (`200 OK`) with `HealthLivenessResponseDto` (`status: "ok"`, `service`, `environment`, `uptimeSeconds`, `timestamp`), independent of database availability.
- **`GET /api/v1/health/ready`**:
  - Probes live MongoDB (`admin().ping()`) and Redis (`ping()`) readiness, returning `200 OK` (`status: "ready"`) when all dependencies are `"up"` or `503 Service Unavailable` (`status: "not_ready"`) otherwise. Does not expose connection strings, credentials, or stack traces.

## Important Implementation Notes

- **SOLID & DTO boundaries:** Request validation (`validateRequest` in `src/common/validation/`) parses `params`, `query`, and `body` via Zod and stores typed DTOs on `res.locals.validated` (keeping compatibility with Express 5's read-only `req.query`). Controllers return explicit Response DTOs and never expose raw Mongoose documents.
- **Socket.IO security status:** Socket.IO is initialized on the Node HTTP server with explicit `CORS_ORIGIN` enforcement and safe lifecycle logging, **without** authentication middleware or room/feature events yet. **Unauthenticated socket connections are not production-secure**; handshake authentication will be added in the authentication feature before enabling real-time events.

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [Architecture Overview](../docs/ARCHITECTURE.md)
- [Database Design](../docs/DATABASE_DESIGN.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
