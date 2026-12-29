# Voxora Backend

The server-side modular monolith application for **Voxora**, built with Node.js, TypeScript (strict mode), Express, Socket.IO, Mongoose, `node-redis`, BullMQ, Zod, and Pino.

For full engineering standards and architectural rules, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Expose the versioned HTTP REST API (`/api/v1`) with security headers (`helmet`), explicit CORS allowlist (`credentials: true`), bounded body parsing, request ID logging, and centralized error handling.
- Distinguish application liveness (`/api/v1/health`) from live dependency readiness (`/api/v1/health/ready` probing MongoDB and Redis).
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
│   │   ├── constants/      # Shared HTTP status codes
│   │   ├── errors/         # AppError and operational HTTP error classes
│   │   ├── responses/      # Standardized sendSuccess / sendError envelopes
│   │   └── types/          # Shared API and dependency health types
│   ├── config/             # Zod environment validation (env.ts)
│   ├── database/
│   │   ├── mongodb/        # Mongoose connection + ping readiness check
│   │   └── redis/          # node-redis client + ping readiness check
│   ├── infrastructure/
│   │   ├── logger/         # Pino logger with credential/token redaction
│   │   ├── queue/          # BullMQ node-redis clientFactory + queue lifecycle
│   │   └── socket/         # Socket.IO server setup + lifecycle placeholders
│   ├── middleware/         # Request ID logging, 404 forwarding, centralized error handler
│   ├── modules/
│   │   └── health/         # Liveness (/api/v1/health) and readiness (/api/v1/health/ready)
│   ├── app.ts              # Express app factory (testable without opening a port)
│   └── server.ts           # Startup bootstrap, Socket.IO attach, graceful shutdown
├── tests/
│   ├── integration/        # Supertest HTTP integration tests
│   └── unit/               # Env validation and centralized error-handler unit tests
├── .env.example
├── eslint.config.js
├── tsconfig.json
├── tsconfig.build.json
└── vitest.config.ts
```

## Environment Variables

Copy `.env.example` to `.env` before running the server locally. Startup validation enforces required variables and rejects wildcard `*` in `CORS_ORIGIN`.

| Variable              | Description                                                                    | Example / Default        |
| --------------------- | ------------------------------------------------------------------------------ | ------------------------ |
| `NODE_ENV`            | Runtime mode (`development`, `test`, `production`)                             | `development`            |
| `APP_NAME`            | Service identifier in logs and health responses                                | `voxora-backend`         |
| `HOST`                | Network interface to bind                                                      | `127.0.0.1`              |
| `PORT`                | HTTP server port (`1–65535`, required)                                         | `4000`                   |
| `LOG_LEVEL`           | Pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`)  | `info`                   |
| `SHUTDOWN_TIMEOUT_MS` | Graceful shutdown force-exit timeout in ms                                     | `10000`                  |
| `CORS_ORIGIN`         | Comma-separated allowed `http`/`https` origins (required, no `*`)              | `http://localhost:5173`  |
| `MONGODB_URI`         | MongoDB Atlas URI (required in `production`, optional in `development`/`test`) | `mongodb+srv://...`      |
| `REDIS_URL`           | Redis URI (required in `production`, optional in `development`/`test`)         | `redis://127.0.0.1:6379` |

## Local Development Setup

Prerequisites: Node.js `>=22.12.0` and npm `>=10`.

```bash
cd backend
npm install
cp .env.example .env
npm run dev
```

Node 22's built-in `--env-file-if-exists=.env` flag loads `.env` automatically for `npm run dev` and `npm start`.

## Available Scripts

- `npm run dev` — Start development server with `tsx watch` and `.env` loading.
- `npm run build` — Compile TypeScript production output to `dist/` (`tsconfig.build.json`).
- `npm start` — Run compiled `dist/server.js` with Node.js.
- `npm run typecheck` — Run strict `tsc --noEmit` across `src/` and `tests/`.
- `npm run lint` — Run ESLint across TypeScript files.
- `npm run format` / `npm run format:check` — Format or check formatting with Prettier.
- `npm run test` / `npm run test:watch` — Run Vitest unit and Supertest integration tests.

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [Architecture Overview](../docs/ARCHITECTURE.md)
- [Database Design](../docs/DATABASE_DESIGN.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
