# Voxora — Project & Engineering Specification

> **Working product name:** Voxora  
> **Project type:** Real-time polling and group discussion platform  
> **Status:** Engineering baseline / living specification  
> **Target completion:** January 5, 2027  
> **Primary development approach:** AI-assisted implementation with human-owned architecture and review

This document is the project's shared source of truth. Read it before implementing any feature. Feature-specific prompts must add the relevant detailed architecture, data flow, event contracts, UI references, acceptance criteria, and test scenarios; they must not contradict this baseline silently.

---

# 1. Product overview

## 1.1 What we are building

Voxora is a real-time interactive polling and chat application. A host or authorized participant can create a poll, invite or admit participants into a room, and let everyone vote and discuss the topic in a shared live experience.

Participants should be able to see poll questions and options, submit a vote, see live result changes without refreshing, send and receive chat messages, see typing indicators, and manage their own messages. The application should support user accounts, authenticated sessions, persistent profiles, poll and message history, and user notification preferences.

The product combines the core experience of live audience-polling products such as Slido/Mentimeter with the room-based conversation experience of products such as Discord/Slack. These are product references for interaction patterns, not instructions to copy their branding or exact interface.

## 1.2 Product goals

- Make joining a room, understanding a poll, voting, and joining the discussion intuitive.
- Deliver low-latency updates to all authorized connected participants.
- Prevent duplicate, unauthorized, or invalid votes.
- Keep chat responsive while protecting users from spam and abuse.
- Persist important data reliably.
- Support a large number of concurrent connections and vote submissions within the limits of the chosen hosting architecture.
- Keep the codebase maintainable, testable, observable, secure, and easy to extend.
- Build a polished responsive experience for desktop, tablet, and mobile.

## 1.3 Core user journeys

1. A visitor registers or logs in.
2. The user creates a room or joins an existing room using a valid room link/code, subject to room access rules.
3. The user views the room's active poll and discussion.
4. The user casts one valid vote per poll, subject to the poll's voting policy.
5. The server accepts and records the vote and distributes updated results to authorized room members.
6. Participants exchange messages in real time and see typing presence.
7. A message author can edit or delete their own message within the product's rules.
8. Users can mute chat sounds/notifications without disabling essential system feedback.
9. Users can revisit permitted poll results and message history.
10. A host/moderator can manage room membership, polls, and inappropriate content according to authorization rules.

## 1.4 Scope and explicit boundaries

### In scope

- User registration, login, logout, refresh-token lifecycle, and authenticated profile.
- Rooms and membership/access control.
- Poll creation and management.
- Single-choice voting for the initial poll type, with a design that can accommodate additional poll types later.
- Live vote-result broadcasting.
- Room-based real-time chat.
- Typing indicators and online/presence information where useful.
- Chat history, edit, delete, and notification preferences.
- Redis-backed vote aggregation and asynchronous/batched persistence to MongoDB.
- Unit, integration, end-to-end, and load testing.
- CI/CD, production configuration, logging, monitoring, and deployment.

### Not in the initial scope

- Multi-region architecture.
- Multiple backend application servers, horizontal autoscaling, database sharding, or MongoDB replica-set administration beyond Atlas-managed configuration.
- Complex enterprise SSO.
- Native mobile applications.
- Payments or monetization.
- Advanced analytics/data warehouse.

Do not build distributed infrastructure merely for appearance. However, avoid code and data assumptions that make future scaling unnecessarily difficult.

---

# 2. Technology stack

Use TypeScript throughout the frontend and backend.

## 2.1 Frontend

- React
- TypeScript with strict compiler settings
- Vite
- React Router
- Redux Toolkit for shared client state
- RTK Query for server-state fetching, caching, invalidation, and request deduplication
- Socket.IO Client for real-time communication
- CSS Modules or a consistently chosen styling system; decide before implementation and use consistently
- React Hook Form for complex forms
- Zod for client-side schemas and inferred types where appropriate
- A consistent accessible component/icon library may be selected after UI direction is established
- Vitest
- React Testing Library
- MSW for API mocking in frontend tests
- Playwright for end-to-end browser tests

Avoid adding a library when native platform capabilities or existing project dependencies already solve the problem.

## 2.2 Backend

- Node.js LTS
- TypeScript with strict compiler settings
- Express
- Socket.IO
- MongoDB Atlas
- Mongoose or the official MongoDB driver: choose one after considering schema validation, transactions, indexes, and repository abstraction; do not mix data-access approaches without a clear reason
- Redis-compatible managed service for counters, deduplication, ephemeral state, and job coordination
- A Redis client such as ioredis or node-redis: select one and standardize
- A background job mechanism such as BullMQ if its queue semantics fit the persistence workflow
- Zod for request/event validation, or another single consistent validation library
- Pino for structured logging
- Helmet for secure HTTP headers
- CORS configuration with explicit trusted origins
- Rate-limiting middleware, with Redis-backed shared limits where appropriate
- Vitest or Jest for unit/integration tests
- Supertest for HTTP integration tests
- Socket.IO client in real-time integration tests
- k6 for load testing

## 2.3 Infrastructure and developer tooling

- MongoDB Atlas
- Managed Redis (for example, a suitable Redis-compatible hosted service)
- GitHub repository
- GitHub Actions for CI/CD
- Vercel for frontend hosting
- Render for backend hosting
- Environment-specific configuration and secrets
- Dependabot or an equivalent dependency-update process
- ESLint and Prettier
- Husky and lint-staged if they improve local feedback without making commits fragile
- Docker for reproducible local development and CI where useful
- OpenAPI documentation for HTTP APIs
- A documented Socket.IO event contract
- Error tracking and uptime/health monitoring appropriate to the deployment budget

Verify compatibility between Node.js, package versions, Render, Vercel, Atlas, and the selected Redis provider before locking dependencies.

---

# 3. High-level architecture

Use a modular monolith for the backend initially. It is simpler to build, test, deploy, and operate than premature microservices, while keeping domain boundaries clear.

```text
                   ┌──────────────────────────┐
                   │       React + TS         │
                   │       Vercel             │
                   │                          │
                   │ UI / Redux / RTK Query   │
                   │ Socket.IO Client         │
                   └────────────┬─────────────┘
                                │ HTTPS / WSS
                                │
                   ┌────────────▼─────────────┐
                   │     Node + Express       │
                   │       Render             │
                   │                          │
                   │ REST API + Socket.IO     │
                   │ Auth / Rooms / Polls     │
                   │ Chat / Validation        │
                   └──────┬─────────┬─────────┘
                          │         │
                 ┌────────▼───┐ ┌───▼──────────┐
                 │   Redis    │ │ MongoDB Atlas│
                 │ vote state │ │ durable data │
                 │ queues     │ │ users/rooms  │
                 │ rate limit │ │ polls/chat   │
                 └──────┬─────┘ └──────────────┘
                        │
                 ┌──────▼──────────┐
                 │ Background jobs │
                 │ aggregation and │
                 │ durable writes  │
                 └─────────────────┘
```

The diagram is conceptual. The actual implementation must document which process owns each operation, how jobs are retried, and what happens during failures.

## 3.1 Architectural principles

- Prefer clear module boundaries and explicit dependencies.
- Apply dependency inversion so high-level business rules depend on focused contracts rather than low-level infrastructure implementations (see Section 12.4).
- Maintain strict separation between transport DTOs, domain types/entities, and persistence models across layers (see Section 12.5).
- Keep controllers/transport handlers thin.
- Keep business rules in services/use cases.
- Keep database access behind repositories.
- Keep validation at system boundaries.
- Do not let frontend code decide authorization or trusted identity.
- Do not use Socket.IO as a substitute for durable storage.
- Do not make a successful vote acknowledgement depend on a fragile, unpersisted in-memory-only state.
- Make important write operations idempotent where practical.
- Use explicit contracts for HTTP responses, Socket.IO events, and background jobs.
- Prefer simple, measurable optimizations over speculative complexity.

---

# 4. Frontend architecture — Atomic Design

Organize the React application using Atomic Design concepts, while avoiding excessive abstraction.

Suggested structure:

```text
frontend/
├── public/
├── src/
│   ├── app/
│   │   ├── store/
│   │   ├── router/
│   │   ├── providers/
│   │   └── config/
│   ├── assets/
│   ├── styles/
│   │   ├── tokens/
│   │   ├── globals/
│   │   └── themes/
│   ├── components/
│   │   ├── atoms/
│   │   ├── molecules/
│   │   ├── organisms/
│   │   └── templates/
│   ├── features/
│   │   ├── auth/
│   │   ├── rooms/
│   │   ├── polls/
│   │   ├── voting/
│   │   ├── chat/
│   │   ├── notifications/
│   │   └── profile/
│   ├── hooks/
│   ├── lib/
│   ├── services/
│   ├── types/
│   ├── utils/
│   └── main.tsx
├── tests/
└── ...
```

The exact structure may be refined before scaffolding. Avoid duplicating the same responsibility across `components`, `features`, and `services`.

## 4.1 Component rules

- Atoms: buttons, inputs, labels, avatars, badges, icons, spinners.
- Molecules: form fields, poll option rows, message composer, user identity chip.
- Organisms: poll card, results panel, chat panel, room header, participant list.
- Templates: reusable page layouts.
- Pages/routes: compose feature components and templates.
- Components should have clear props and one primary responsibility.
- Extract a component when it improves reuse, readability, testing, or separation—not merely to reduce line count.
- Avoid giant components and deeply nested conditional JSX.
- Keep business logic out of presentation components where practical.
- Use accessible semantic HTML, keyboard support, visible focus states, and appropriate ARIA attributes.
- All user-facing forms and application-level notifications must follow the mandatory frontend validation standards (Section 12.6) and global `react-hot-toast` standards (Section 16.4).

## 4.2 State management

Use Redux Toolkit deliberately.

- RTK Query: server-owned data such as profiles, rooms, polls, poll history, and paginated messages.
- Redux slices: genuinely shared client state such as UI preferences, active room context, notification settings, and transient client state that multiple components need.
- Local component state: isolated UI state such as an open dropdown or current input value.
- Socket.IO: real-time transport, not a second uncontrolled source of truth.

Define how Socket.IO events update RTK Query caches or Redux state. Avoid fetching the same data through both RTK Query and ad-hoc effects. Avoid duplicating all server data in multiple stores.

## 4.3 Performance and loading

- Use route-level lazy loading and React `Suspense` for appropriate page boundaries.
- Split large optional features and heavy dependencies.
- Use stable keys for lists.
- Use memoization (`memo`, `useMemo`, `useCallback`) only where profiling or clear referential-stability needs justify it.
- Avoid unnecessary global state and broad subscriptions.
- Paginate or cursor-load chat history; do not render unbounded message history.
- Consider virtualization only if message/participant list size warrants it.
- Debounce search and other high-frequency user input where appropriate.
- Avoid unnecessary API calls; use RTK Query cache, tags, invalidation, polling only when justified, and request deduplication.
- Optimize images and use appropriate formats/sizes.
- Keep bundle size visible through build analysis.
- Provide loading, empty, error, offline, reconnecting, and optimistic-update states.
- Ensure the app remains usable on narrow screens and slower networks.

## 4.4 Real-time UI behavior

- Handle connection, disconnection, reconnecting, and reconnect failure states.
- Avoid showing duplicate messages when an optimistic message is later echoed by the server.
- Use stable message IDs and client-generated correlation IDs where useful.
- Typing indicators must expire automatically and must not be treated as durable data.
- Presence should be treated as ephemeral and potentially eventually consistent.
- Reconcile optimistic vote/chat UI with server acknowledgements and authoritative server events.
- Do not assume a socket event was received merely because it was emitted.

---

# 5. Backend architecture — Repository / layered architecture

Use a modular monolith organized by domain. Within each module, separate transport, business logic, and persistence.

Suggested structure:

```text
backend/
├── src/
│   ├── app.ts
│   ├── server.ts
│   ├── config/
│   ├── constants/
│   ├── common/
│   │   ├── errors/
│   │   ├── middleware/
│   │   ├── responses/
│   │   ├── validation/
│   │   ├── utils/
│   │   └── types/
│   ├── infrastructure/
│   │   ├── database/
│   │   ├── redis/
│   │   ├── queues/
│   │   ├── logger/
│   │   └── socket/
│   ├── modules/
│   │   ├── auth/
│   │   │   ├── controllers/
│   │   │   ├── services/
│   │   │   ├── repositories/
│   │   │   ├── models/
│   │   │   ├── validators/
│   │   │   ├── routes/
│   │   │   ├── types/
│   │   │   └── tests/
│   │   ├── users/
│   │   ├── rooms/
│   │   ├── polls/
│   │   ├── votes/
│   │   ├── chat/
│   │   └── notifications/
│   ├── jobs/
│   ├── sockets/
│   │   ├── handlers/
│   │   ├── middleware/
│   │   └── events/
│   └── docs/
├── tests/
├── scripts/
└── ...
```

Each module should contain only the layers it actually needs; do not create empty boilerplate folders mechanically.

## 5.1 Layer responsibilities

- Routes: map HTTP paths to middleware and controllers.
- Controllers: translate HTTP input/output; no business rules or database queries.
- Socket handlers: validate/authorize event input and call services; keep them thin.
- Services/use cases: implement business rules and orchestrate operations.
- Repositories: encapsulate MongoDB queries and persistence.
- Models/schemas: define persistence shape, constraints, and indexes.
- Validators: validate untrusted HTTP and Socket.IO inputs at system boundaries using explicit DTOs and Zod schemas (Section 12.5 and Section 12.6).
- Jobs/workers: process asynchronous work with retry and idempotency.
- Infrastructure: database, Redis, queues, logger, rate limiting, transactional email providers, and Socket.IO setup.

Do not create unnecessary interfaces or dependency-injection complexity for every small function. Use abstractions where they provide testability or isolate infrastructure.

---

# 6. MongoDB Atlas and data design

Configure MongoDB Atlas from the beginning, including separate development and production databases or clusters as appropriate. Never commit credentials.

Likely collections:

- `users`
- `refresh_sessions` or `refresh_tokens`
- `rooms`
- `room_members`
- `polls`
- `votes` or durable vote records, depending on the chosen vote architecture
- `messages`
- `notification_preferences`
- optional `audit_logs`

The exact schema must be designed before implementation and recorded in a separate data-model document or feature prompt.

## 6.1 Data design requirements

- Use stable ObjectId identifiers (or another deliberate ID strategy).
- Add indexes based on actual query patterns.
- Add unique constraints for identities and vote uniqueness where applicable.
- Use timestamps consistently (`createdAt`, `updatedAt`, and domain-specific timestamps).
- Use pagination for potentially large collections.
- Avoid unbounded embedded arrays for chat messages or votes.
- Select appropriate TTL indexes for expiring sessions/tokens only after considering rotation and revocation semantics.
- Use MongoDB transactions only where multi-document atomicity is required and supported by the selected Atlas deployment tier.
- Do not assume every MongoDB operation is automatically transactional.
- Define retention and deletion behavior for user data and messages.
- Avoid storing secrets or raw refresh tokens.

## 6.2 Query and index discipline

For every feature, document:
- Read query patterns.
- Write patterns.
- Expected cardinality.
- Required indexes.
- Pagination approach.
- Consistency requirements.
- Potential hot documents/keys.
- Expected growth and retention.

Use `explain()` against representative queries when optimizing. Do not add indexes blindly; indexes consume memory and increase write cost.

---

# 7. Redis-backed voting architecture

This is a key architectural decision and must be designed carefully.

## 7.1 Why Redis

A popular poll can receive many votes in a short burst. Writing every counter increment directly to a single MongoDB poll document can create write contention and unnecessary database load.

Redis can accept fast atomic counter updates and hold temporary aggregation state. A background worker can periodically persist aggregated changes to MongoDB in batches.

## 7.2 Important correctness warning

A naive design that increments Redis and later writes a counter snapshot to MongoDB can lose votes if:
- the worker crashes between reading and acknowledging a batch;
- a flush overlaps with new increments;
- a Redis key expires or is evicted;
- the Redis service loses data;
- the job is retried and applies the same increment twice;
- the application acknowledges a vote before the vote is durably recorded anywhere.

Therefore, **do not implement “Redis counter + periodic MongoDB bulk write” as a simple GET, write, then DEL sequence.**

Before coding, define the durability and consistency contract.

## 7.3 Recommended initial design to evaluate

Use Redis for fast, atomic vote acceptance and aggregation, with a durable, idempotent processing path.

Possible flow:

1. Authenticate the user and verify room membership and poll state.
2. Validate the option and poll rules.
3. Use an atomic Redis operation (Lua script or an equivalent transaction-safe operation) to enforce one vote per user per poll and increment the selected option.
4. Record a unique vote event in a durable queue/stream or another recoverable mechanism before treating the vote as accepted, according to the chosen durability contract.
5. Return an acknowledgement with the accepted vote/result version.
6. Broadcast updated aggregate results to the room.
7. A worker consumes vote events in batches and persists durable vote records and/or aggregate changes to MongoDB.
8. Mark events processed only after successful durable persistence.
9. Retry failures safely using idempotency keys/unique constraints.
10. Reconcile Redis aggregate state with durable MongoDB records when needed.

Evaluate Redis Streams, BullMQ, or another queue carefully. BullMQ is useful for jobs, but the design must still guarantee that accepted votes cannot silently disappear. A queue job and a Redis counter are not automatically one atomic operation unless deliberately coordinated.

## 7.4 Required design decisions before implementation

Document and decide:

- What does “vote accepted” mean?
- At what point can the server acknowledge a vote?
- What durability guarantees does the selected Redis provider offer?
- Is Redis persistence enabled, and what are its limits?
- What happens if Redis is unavailable?
- What happens if MongoDB is unavailable?
- How are duplicate vote requests handled?
- How are retries made idempotent?
- How are poll close and vote submission serialized?
- How are late events handled?
- How are counters reconciled?
- How are pending events drained during graceful shutdown?
- What is the maximum acceptable delay before MongoDB reflects a vote?
- How are Redis memory limits, eviction policy, and key TTLs configured?

For strict correctness, consider persisting an individual durable vote or durable event before acknowledging, while using Redis for the live aggregate. This costs more writes but gives a clearer recovery path. Compare alternatives with measured load and the assignment's expected traffic before choosing.

## 7.5 Redis key design

Use namespaced, versioned keys, for example:

```text
poll:{pollId}:results
poll:{pollId}:voters
poll:{pollId}:events
room:{roomId}:presence
user:{userId}:rate-limit:vote
```

These are illustrative; final keys must account for Redis Cluster hash-slot rules if that deployment is ever adopted.

## 7.6 Live result broadcasting

- Broadcast only to authorized room members.
- Prefer room-scoped Socket.IO events rather than broadcasting private room data globally.
- Send aggregate results, not every user's private information.
- Include a result version or sequence number to help clients ignore stale updates.
- Consider coalescing high-frequency result broadcasts (for example, publish the latest aggregate at a controlled interval) while still acknowledging each accepted vote promptly.
- Define whether clients see exact counts, percentages, or both.
- Define what happens when a user reconnects and needs the authoritative latest result.

---

# 8. Authentication, sessions, and authorization

Use JWT-based authentication with secure cookie transport and refresh-token rotation.

## 8.1 Token strategy

A recommended pattern to evaluate and document:

- Short-lived access JWT.
- Longer-lived refresh token.
- Refresh token stored in a `HttpOnly`, `Secure` cookie.
- Access token delivery/storage must be explicitly decided. Prefer avoiding persistent browser localStorage for sensitive bearer tokens. An HttpOnly cookie-based access token is also possible, but requires careful CSRF protection.
- Store only a hash of refresh tokens in the database.
- Rotate refresh tokens on successful refresh.
- Detect refresh-token reuse and revoke the affected token family/session.
- Support logout from current session and logout from all sessions.
- Revoke/blacklist access tokens by `jti` until expiry if immediate access-token revocation is required; use Redis with TTL or a durable strategy appropriate to the threat model.
- Keep token secrets/keys in environment secrets, never in source control.
- Define key rotation and token-version strategy.

## 8.2 Cookie and cross-origin considerations

The frontend is hosted on Vercel and backend on Render, likely on different sites/domains.

- Configure cookies with `HttpOnly` and `Secure` in production.
- Cross-site cookies generally require `SameSite=None; Secure`; verify the actual frontend/backend domain relationship and browser behavior.
- Configure Express CORS with an explicit allowlist and `credentials: true`.
- Configure Socket.IO CORS/credential behavior consistently.
- Use `credentials: 'include'` in browser HTTP requests when cookie authentication requires it.
- Implement CSRF protection for cookie-authenticated state-changing HTTP requests. Choose a suitable pattern such as SameSite policy plus CSRF token/double-submit/origin verification; do not assume CORS alone prevents CSRF.
- Validate `Origin`/`Host` for sensitive WebSocket handshakes and events as appropriate.
- Consider custom domains under the same registrable domain if cookie behavior becomes a deployment constraint; do not assume separate Vercel and Render default domains will behave like same-site cookies.

## 8.3 Authorization

Authentication answers “who are you?” Authorization answers “what are you allowed to do?”

Implement server-side checks for:
- Room membership and room roles.
- Creating, editing, closing, or deleting polls.
- Voting in a poll.
- Reading room chat history.
- Sending, editing, and deleting messages.
- Managing participants.
- Moderator/admin actions.

Never trust a client-supplied `userId`, role, room membership, or message ownership. Derive identity from the authenticated server session/token.

## 8.4 Password and account security

- Hash passwords using Argon2id or bcrypt with a reviewed cost configuration.
- Never store plaintext passwords.
- Validate email and password inputs.
- Use generic login errors where appropriate to reduce account enumeration.
- Add Redis-backed rate limits to login, registration, email OTP verification/resend, refresh, logout-related endpoints, password reset, and other sensitive endpoints, returning `429 Too Many Requests` with `Retry-After` and failing closed safely in production (see [ADR 0010](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)).
- Any feature involving user registration or other explicitly verified identities must implement the verification requirements documented in the relevant feature specification end-to-end (for example, registration email OTP verification via the transactional email abstraction and Redis temporary OTP storage ([ADR 0011](./ADR/0011-redis-temporary-email-otp-storage.md)) before establishing an authenticated session); never fake verification flows or authenticate unverified accounts as verified.
- Do not log passwords, OTPs, SMTP credentials, tokens, cookies, or sensitive personal data.

---

# 9. Socket.IO real-time architecture

Define a central event contract. Avoid arbitrary event names and inconsistent payload shapes.

Initial event families may include:

### Connection and room membership
- `connection`
- `room:join`
- `room:leave`
- `room:joined`
- `room:error`
- `presence:updated`

### Polling
- `poll:created`
- `poll:updated`
- `poll:closed`
- `vote:submit`
- `vote:accepted`
- `vote:rejected`
- `poll:results`

### Chat
- `chat:send`
- `chat:message`
- `chat:edit`
- `chat:edited`
- `chat:delete`
- `chat:deleted`
- `chat:typing:start`
- `chat:typing:stop`

### System
- `system:error`
- `connection:status`

These are candidate names, not a final contract. Create a typed event map shared or generated between frontend and backend where practical.

## 9.1 Socket security and correctness

- Authenticate the socket handshake.
- Validate every event payload.
- Authorize every room join and every room-scoped action.
- Do not accept arbitrary room IDs without membership checks.
- Apply per-user and per-socket rate limits.
- Limit message length and payload size.
- Escape/render user content safely; never inject raw HTML.
- Handle disconnects and reconnects.
- Remove stale typing indicators and presence records using TTL/expiry.
- Acknowledge commands that require confirmation.
- Define error event/acknowledgement contracts.
- Ensure duplicate/retried events are safe where possible.
- Avoid sending secrets or unnecessary user data in socket payloads.
- Configure ping/timeout settings only after testing the host's connection behavior.
- Document Render's WebSocket support, instance behavior, idle behavior, and service limits for the chosen plan.

---

# 10. Chat feature design

Chat is durable user content, unlike typing state.

Requirements:
- Send and receive messages in real time.
- Persist messages in MongoDB.
- Load history using cursor pagination.
- Edit and delete only messages the user owns, except authorized moderation actions.
- Keep message IDs stable.
- Track `createdAt`, `updatedAt`, `editedAt`, and deletion state as appropriate.
- Decide whether deletion is hard delete or soft delete and document the reason.
- Broadcast edits/deletions to authorized room members.
- Prevent duplicate message creation on retries using a client-generated idempotency/correlation ID.
- Validate content length and reject empty/whitespace-only messages.
- Add anti-spam rate limits.
- Consider moderation/reporting controls and a basic block/mute model if time permits.
- Support notification mute preferences.
- Do not persist typing events as chat messages.

For high message volume, use pagination and indexes such as `(roomId, createdAt, _id)` based on the actual query design.

---

# 11. Poll feature design

Requirements:
- Create, edit, publish, close, and view polls subject to permissions.
- Support a question and validated options.
- Define poll lifecycle states such as draft, active, closed, archived.
- Define whether users can change votes. Initial recommendation: one vote per user per poll, no vote changes unless explicitly enabled by poll settings.
- Enforce vote uniqueness on the server and in the durable data model.
- Prevent voting after poll closure.
- Handle simultaneous vote submissions and poll closure consistently.
- Define anonymous versus named voting as an explicit poll setting if required.
- Define who can see live results and when results become visible.
- Return authoritative results on join/reconnect.
- Use server timestamps.
- Validate option IDs against the poll.
- Define behavior for deleted/edited options after voting begins; safest initial rule is to freeze options once active.

Potential future poll types: multiple choice, anonymous polls, timed polls, ranked-choice polls. Do not implement them unless explicitly added to scope.

---

# 12. API and code standards

## 12.1 API design

- Use a consistent `/api/v1` prefix.
- Use resource-oriented route names and appropriate HTTP methods.
- Use a common success/error response contract.
- Use centralized error handling.
- Use correct HTTP status codes from a shared constants module.
- Keep API route paths and event names in centralized, typed constants where that improves consistency.
- Validate params, query strings, and request bodies.
- Use pagination contracts consistently.
- Generate and maintain OpenAPI documentation.
- Avoid returning internal database documents directly.
- Do not expose stack traces or internal error details in production responses.

Example response shape (adapt only through a documented decision):

```json
{
  "success": true,
  "message": "Poll retrieved successfully",
  "data": {},
  "meta": {}
}
```

Example error shape:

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

## 12.2 Coding standards

- TypeScript strict mode; avoid `any`. If unavoidable, isolate it and explain why.
- Use shared types for API and socket contracts where practical.
- Use named constants for repeated values, event names, routes, limits, and status codes.
- Do not scatter magic strings/numbers.
- Use consistent naming conventions.
- Prefer small, readable, single-purpose functions.
- Avoid duplicate code; extract shared utilities only when genuinely shared.
- Avoid unnecessary boilerplate and unnecessary layers.
- Do not optimize for the fewest lines of code. Optimize for readability, correctness, and maintainability.
- Use `async/await` and handle rejected promises.
- Do not swallow errors.
- Avoid broad `try/catch` blocks that hide the original failure.
- Use structured logging rather than `console.log` in production code.
- Keep secrets and environment-specific values in validated configuration.
- Do not commit `.env` files.
- Keep comments focused on non-obvious reasoning, not restating code.
- Do not leave TODOs, placeholder implementations, fake success responses, or disabled tests in completed features.
- Use linting and formatting consistently.
- Follow the SOLID principles (Section 12.4) and Request/Response DTO standards (Section 12.5) consistently across backend code.
- Never expose Mongoose documents or raw database records directly from controllers or API contracts.
- Never pass raw, unvalidated `req.body`, `req.params`, or `req.query` objects directly into services or repositories.

## 12.3 Environment configuration

Validate required environment variables at startup. Maintain `.env.example` with names and safe placeholders only.

Separate configuration for:
- local development
- test
- production

Never expose backend secrets through Vite `VITE_` variables. Only public frontend configuration belongs in the frontend environment.

## 12.4 SOLID principles (mandatory)

All five SOLID principles are mandatory across the backend codebase and must be applied pragmatically to improve maintainability, clarity, and testability.

### Single Responsibility Principle (SRP)

- Every class, module, service, controller, repository, middleware, and utility must have one clearly defined responsibility.
- Controllers must not contain business logic or database queries.
- Services must not handle HTTP-specific concerns (such as status codes, headers, or `Request`/`Response` objects).
- Repositories must not contain business rules.
- Avoid giant services and controllers with unrelated responsibilities.
- Separate infrastructure concerns (logging, database/Redis clients, queues, transport setup) from domain logic.

### Open/Closed Principle (OCP)

- Design modules so new functionality can be introduced with minimal modification to stable existing code.
- Prefer composition and well-defined abstractions where appropriate.
- Avoid large conditional structures that must continually be modified whenever a new business variation is introduced.
- Do not introduce abstraction merely to satisfy this principle without a concrete variation point.

### Liskov Substitution Principle (LSP)

- Subtypes and implementations must respect the behavioral contracts of their parent abstractions or interfaces.
- Implementations must not unexpectedly weaken preconditions or strengthen postconditions.
- Do not create misleading inheritance relationships.
- Prefer composition when inheritance does not represent a genuine subtype relationship.

### Interface Segregation Principle (ISP)

- Keep interfaces small, focused, and specific to the consumers that use them.
- Avoid large interfaces that force implementations to support unrelated methods.
- Define repository and service contracts around actual consumer responsibilities.
- Do not create interfaces for every class without a real requirement.

### Dependency Inversion Principle (DIP)

- High-level business logic must not depend directly on low-level infrastructure implementations.
- Use dependency injection or constructor-based/factory parameter passing where it provides meaningful decoupling and testability.
- Services should depend on focused contracts rather than concrete database or infrastructure implementations when an abstraction is justified.
- Keep infrastructure-specific implementations at the appropriate architectural boundary.

### Practical SOLID enforcement

SOLID must improve maintainability and testability, not create unnecessary complexity.

- Do not introduce unnecessary interfaces, factories, abstract classes, or heavy dependency-injection frameworks.
- Do not create additional layers without a clear responsibility.
- Use simple dependency injection and composition where appropriate.
- Keep implementations understandable and easy to test.
- Follow SOLID consistently in both existing and newly implemented code.
- Review code for SOLID violations during implementation and code review.

## 12.5 Request DTOs and Response DTOs (mandatory)

Explicit Request and Response DTOs are mandatory at backend API boundaries.

### Request DTOs

- Every HTTP endpoint that accepts request data must define an explicit Request DTO.
- Separate DTOs must be defined for request body, route parameters, and query parameters when applicable.
- Validate untrusted incoming data at the HTTP boundary using Zod.
- Request DTOs must contain only fields that the client is allowed to submit.
- Do not accept arbitrary objects or pass raw `req.body`, `req.params`, or `req.query` directly into services or repositories.
- Do not trust client-supplied user IDs, roles, ownership information, or other server-controlled values.
- Infer TypeScript types from Zod schemas where practical to avoid duplicated definitions.
- Use strict validation, sensible constraints, and explicit handling of unknown properties (for example, rejecting or stripping unexpected keys intentionally).
- Avoid accepting persistence-layer fields such as `_id`, internal flags, or timestamps unless an endpoint explicitly requires them.

### Response DTOs

- Every HTTP endpoint must return an explicitly defined Response DTO or a documented common response contract.
- Never return Mongoose documents or raw database records directly from controllers.
- Do not expose internal database fields, password hashes, refresh-token hashes, secrets, or private implementation details.
- Map domain/persistence data explicitly into Response DTOs before returning data to the client.
- Keep response shapes consistent across endpoints.
- Use separate DTOs when different endpoints require different representations of the same domain entity.
- Define appropriate DTOs for paginated responses, metadata, validation errors, and other reusable response patterns.

### DTO and architecture separation

Maintain clear separation between:

1. **Request DTOs** — validated transport contracts defining what the client is allowed to send.
2. **Domain types/entities** — business concepts and application data passed between controllers, services, and repositories.
3. **Persistence models** — Mongoose schemas and database representations confined to repositories.
4. **Response DTOs** — explicit transport contracts defining what the API is allowed to return.

Do not reuse Mongoose model types as API contracts. DTOs represent transport contracts and must not become a place for business logic.

### Naming conventions

Use consistent, descriptive DTO names, for example:

- `CreateRoomRequestDto`
- `UpdateRoomRequestDto`
- `GetRoomParamsDto`
- `GetRoomsQueryDto`
- `RoomResponseDto`
- `UserProfileResponseDto`
- `ApiSuccessResponseDto<T>`
- `ApiErrorResponseDto`

Apply these naming conventions consistently across modules and shared response contracts.

## 12.6 Validation and verification standards (mandatory)

### 12.6.1 Mandatory frontend validation standards

- All user-facing forms must implement client-side validation before submission.
- Use **Zod** for validation schemas and **React Hook Form** for form state, field registration, and submission handling.
- Validation must cover required fields, types, formats, length constraints, allowed values, and cross-field rules where relevant.
- Validate email addresses properly (syntax, whitespace trimming, and length limits).
- Validate passwords against the documented application password policy and validate password confirmation against the original password.
- Validate numeric inputs and boundaries, dates, identifiers, OTP formats, and domain-specific inputs where applicable.
- Display clear, human-readable field-level validation messages visually and programmatically associated with their corresponding form controls.
- Invalid forms must not submit.
- Disable or lock submission while a request is in progress to prevent duplicate submissions.
- Server-side validation must remain authoritative; never trust frontend validation as a security boundary.
- Avoid duplicating complex business rules across multiple places where a shared contract or schema strategy is practical.
- Never display raw technical exceptions, stack traces, or internal error payloads to users.
- Ensure validation errors are accessible (`aria-invalid`, `aria-describedby`, `role="alert"` or live status where appropriate) and keyboard-friendly.

### 12.6.2 Mandatory backend validation standards

- Every incoming HTTP request and Socket.IO event payload must be validated server-side.
- Use **Zod** for request validation across request body, route parameters, query parameters, and relevant headers/cookies.
- Use the existing reusable validation middleware (`validateRequest` + `getValidatedRequest`) and explicit Request DTOs and Response DTOs (Section 12.5).
- Reject malformed, missing, unexpected, or invalid input explicitly (including strict object validation where unknown keys are forbidden).
- Validate type, format, length, range, enum values, and domain constraints.
- Apply normalization consistently at boundaries—especially lowercasing and trimming email addresses and canonicalizing identifiers before persistence, lookup, or rate-limit keying.
- Never trust client-supplied user IDs, ownership claims, roles, permissions, or authorization flags.
- Perform authorization and ownership checks separately from input validation.
- Never expose database errors, stack traces, internal implementation details, OTPs, or secret values.
- Return consistent API error envelopes (`ApiErrorResponseDto`) and meaningful error codes.
- Keep business validation in the appropriate service/domain layer rather than exclusively in controllers.
- Cover valid input, invalid input, and boundary conditions with automated unit and integration tests.
- Validate uploaded files and other non-JSON inputs explicitly if those features are introduced later.
- Protect sensitive endpoints (authentication, OTP verification/resend, refresh, and mutations) against abuse with Redis-backed rate limits.

### 12.6.3 Frontend and backend validation consistency

- Frontend and backend validation rules must remain consistent; backend validation is the final authority.
- Frontend Zod schemas should mirror backend constraints where appropriate.
- Validation rules (such as display name limits, password rules, and OTP format/length) must be explicit and documented.
- Do not rely on browser-native HTML validation alone (`noValidate` on React Hook Form forms when handled by Zod).
- Avoid vague messages such as `"Invalid input"` when a safer, more specific explanation can be provided without weakening anti-enumeration rules.
- Return structured validation error details (`error.details` entries with `location`, `path`, and `message`) that the frontend can map directly to individual form fields.
- Handle both field-level and general API validation errors cleanly across forms and tests.
- Cover validation consistency and error mapping with automated tests.

### 12.6.4 Verified identity and verification-flow mandate

- Features involving user registration or other explicitly verified identities must implement the verification requirements documented in the relevant feature specification end-to-end.
- Unverified identities must not be treated as verified accounts or issued authenticated sessions prior to completing verification.
- Verification secrets (such as email OTPs) must never be persisted in plaintext, logged, or exposed in API responses, and delivery failures must never be silently treated as verification success.

---

# 13. Testing strategy — from the beginning

Every feature must include tests in the same implementation task. Do not postpone testing until the end.

## 13.1 Backend tests

- Unit tests for services, validators, utilities, and business rules.
- Repository tests using a test database or controlled repository mocks, depending on the test's purpose.
- HTTP integration tests using Supertest.
- Authentication and authorization tests.
- Socket.IO integration tests with multiple simulated clients.
- Background job tests for retries, duplicate delivery, and idempotency.
- Redis behavior tests for atomic vote acceptance and duplicate-vote prevention.
- Failure-path tests for Redis/MongoDB outages and worker restarts where feasible.

## 13.2 Frontend tests

- Component tests with React Testing Library.
- Hook and utility tests.
- Redux slice and RTK Query behavior tests where useful.
- MSW-based API integration tests.
- Socket event behavior tests.
- Accessibility checks for key workflows.
- Error, loading, empty, reconnect, and optimistic-update states.

## 13.3 End-to-end tests

Use Playwright for critical user journeys:
- Register/login/logout.
- Create/join a room.
- Create and publish a poll.
- Vote from multiple users.
- Verify all clients receive updated results.
- Verify a user cannot vote twice.
- Send messages between users.
- Verify typing indicators.
- Edit/delete owned messages.
- Verify unauthorized users cannot access a private room or modify another user's message.
- Refresh/reconnect and recover current state.

## 13.4 Load and performance tests

Use k6 or a suitable tool to test:
- Concurrent HTTP users.
- Concurrent Socket.IO connections.
- Vote bursts against one poll.
- Chat message bursts.
- Room join/leave churn.
- Redis and MongoDB behavior under expected load.

Set explicit target scenarios and measure p50/p95/p99 latency, error rate, throughput, queue lag, and resource usage. Do not claim “supports thousands of users” without a reproducible test and documented environment.

---

# 14. Performance and scalability principles

The initial deployment is one backend service on Render, one frontend on Vercel, MongoDB Atlas, and managed Redis. We are not implementing multi-server deployment, sharding, or database replication as project tasks.

Still, build with good performance habits:

- Use Redis for appropriate ephemeral/high-frequency state and aggregation.
- Batch durable writes where correctness permits.
- Use bulk operations carefully and idempotently.
- Use MongoDB indexes aligned with query patterns.
- Paginate chat and other growing datasets.
- Avoid N+1 query patterns.
- Avoid unbounded in-memory arrays/maps for durable data.
- Apply rate limits and payload limits.
- Use compression only where beneficial and compatible with the deployment.
- Avoid unnecessary API calls through cache design and event-driven updates.
- Keep Socket.IO payloads small.
- Coalesce high-frequency aggregate broadcasts if needed.
- Use graceful shutdown to stop accepting new work, finish or safely requeue jobs, and close connections.
- Monitor memory, CPU, event-loop lag, Redis memory, queue depth, MongoDB query latency, and socket counts.
- Profile before applying complex optimizations.

## 14.1 Important hosting constraint

A single Render backend instance is a single application process/instance for this project. Redis-backed state and durable MongoDB storage help correctness and reduce database pressure, but they do not magically remove all single-instance limits. Socket connection capacity, CPU, memory, network limits, service sleep/availability behavior, and plan constraints must be tested.

Do not claim unlimited scalability. Document the tested capacity and known limits.

---

# 15. Security baseline

Security is part of every feature, not a final checklist.

- Helmet and secure HTTP headers.
- Strict CORS allowlist.
- CSRF protection for cookie-authenticated state-changing requests.
- Secure, HttpOnly cookies.
- Password hashing.
- Refresh-token rotation and reuse detection.
- Token revocation/blacklisting strategy.
- Authentication and authorization on both HTTP and Socket.IO.
- Server-side validation for all untrusted inputs.
- Rate limits for authentication, votes, chat, and sensitive operations.
- Request and socket payload size limits.
- Safe output rendering; prevent XSS.
- Protection against NoSQL injection through validated, allowlisted query inputs.
- Avoid exposing stack traces, secrets, tokens, or personal data in logs.
- Use least-privilege Atlas and Redis credentials.
- Restrict Atlas network access appropriately; do not use broad public access in production unless a documented hosting constraint requires it.
- Keep dependencies updated and scan for known vulnerabilities.
- Define account deletion and data-retention behavior.
- Use audit logging for sensitive administrative actions where appropriate.

---

# 16. UI/UX direction and design system

Do not begin feature UI implementation with arbitrary colors or inconsistent styles.

## 16.1 Product references to study

Review current interaction patterns from:
- Slido and Mentimeter: poll creation, voting, live result visualization, participant flow.
- Discord and Slack: chat composition, message actions, typing/presence, room navigation.
- Linear: restrained visual hierarchy, spacing, typography, and polished interaction details.

Use these as inspiration. Do not copy logos, proprietary assets, or exact screens.

## 16.2 Initial visual direction

Working direction: **modern, calm, confident, and collaborative**.

Suggested starting palette (subject to a small visual exploration before finalizing):

| Token | Suggested color | Purpose |
|---|---|---|
| Primary | `#5B5CE2` | Main actions, active navigation |
| Primary hover | `#494AC7` | Hover/pressed action |
| Secondary | `#16A6A1` | Supporting accent and positive emphasis |
| Background | `#F7F8FC` | Main light application background |
| Surface | `#FFFFFF` | Cards and panels |
| Text | `#171923` | Primary text |
| Muted text | `#697386` | Secondary text |
| Border | `#E5E8F0` | Dividers and outlines |
| Success | `#16845B` | Successful actions |
| Warning | `#C98216` | Warnings |
| Danger | `#D64545` | Destructive actions/errors |

Also define dark-theme tokens if dark mode is included. Do not scatter hex values throughout components. Use CSS variables/design tokens.

## 16.3 Design-system requirements

Define:
- Color tokens.
- Typography scale and font choices.
- Spacing scale.
- Border radii.
- Shadows/elevation.
- Breakpoints.
- Focus/hover/active/disabled states.
- Button/input variants.
- Toast/alert patterns.
- Modal/drawer patterns.
- Empty/loading/error states.
- Responsive layout rules.

Check color contrast and keyboard accessibility. The final visual identity should be approved before implementing all screens.

## 16.4 Global toast notification standards (mandatory)

Voxora uses **React Hot Toast (`react-hot-toast`)** as its consistent application-level toast notification system.

### Configuration and placement

- Mount **exactly one** global `<Toaster />` at the application root (`AppProviders`).
- Configure its position as **`top-center`** (`position="top-center"`).
- Do not create separate independent `<Toaster />` instances inside individual pages, layouts, or feature components.
- Style notifications consistently using Voxora design tokens (`surface`, `ink`, `line`, `brand`, `success`, `danger`, `warning`), accessible contrast, and responsive widths usable on mobile and desktop viewports.

### Usage and hygiene rules

- Support success (`toast.success`), error (`toast.error`), loading (`toast.loading`), and informational (`toast`) notifications as appropriate.
- Use concise, meaningful, human-readable messages; never expose stack traces, raw exceptions, tokens, OTPs, passwords, or internal server details in toast notifications.
- Prevent duplicate notifications for the same action or single API failure (use centralized error handling and/or stable toast IDs where appropriate).
- Never display a success toast when an operation has failed.
- Do not show success toasts for every routine background query or silent session refresh.
- Use inline field-level validation messages for form field errors—never fire a toast for every invalid input field.
- Use toasts for meaningful action outcomes and application-level feedback; use loading toasts only for longer operations where UX benefits, and dismiss or update them cleanly upon completion.
- Handle API/network errors centrally where appropriate while allowing feature-specific overrides when needed, and avoid showing both an identical inline general error banner and an identical toast for the same event unless UX clearly requires both.

### Notification behavior reference

| Scenario | Expected notification behavior |
| --- | --- |
| Successful registration submission | Success/informational toast confirming verification code was sent |
| OTP sent or resent successfully | Success toast (without revealing the code) |
| OTP verified | Success toast confirming verification and sign-in |
| Login successful | Success toast |
| Logout / logout-all successful | Informational or success toast |
| Profile or settings updated | Success toast |
| API or network failure | Concise error toast (deduplicated) |
| Session expired during active session | Appropriate session-expiry notification |
| Form field invalid | Inline field-level validation message (no per-field toast) |
| Background data refresh / silent restore | No toast on routine silent refresh |

---

# 17. CI/CD and deployment

## 17.1 Git workflow

Use a simple, consistent workflow:
- Protected `main` branch.
- Feature branches.
- Pull requests for meaningful changes.
- Required CI checks before merge.
- Clear, conventional commit messages if the team adopts Conventional Commits.
- No secrets in commits.
- Keep changes small enough to review.

## 17.2 CI with GitHub Actions

On pull requests and relevant pushes:
1. Install dependencies using the lockfile.
2. Run formatting/lint checks.
3. Run TypeScript type checks.
4. Run backend unit and integration tests.
5. Run frontend tests.
6. Build frontend and backend.
7. Run dependency/security checks where practical.

Add Playwright smoke tests to an appropriate CI stage once the environment is stable.

## 17.3 CD and hosting

- Frontend: Vercel.
- Backend: Render.
- Database: MongoDB Atlas.
- Redis: managed Redis provider.
- Configure separate development/preview and production environment variables.
- Use deployment health checks.
- Run database migrations/index setup as a controlled deployment step where applicable.
- Do not run destructive schema/data changes automatically without review.
- Verify frontend/backend origin and cookie configuration in production.
- Add a post-deploy smoke test.
- Document rollback steps and how to inspect failed deployments.

## 17.4 Production readiness checks

- Health endpoint and readiness checks.
- Graceful shutdown.
- Structured logs.
- Error tracking.
- Uptime monitoring.
- Queue lag and failed-job visibility.
- Database/Redis connectivity checks.
- Environment variable validation.
- Backup and restore awareness for Atlas.
- A documented incident/debugging procedure.

---

# 18. Observability and operations

Use structured logs with request IDs and correlation IDs. Include user/room identifiers only where safe and useful; never log credentials or message contents by default.

Track:
- HTTP request count, latency, and error rate.
- Socket connections, disconnects, and reconnects.
- Vote acceptance/rejection counts.
- Duplicate vote attempts.
- Chat send/edit/delete failures.
- Redis command latency and errors.
- Background queue depth, job duration, retries, and failures.
- MongoDB query latency and connection errors.
- Process memory, CPU, and event-loop lag.

Add a clear health/readiness endpoint. Decide which metrics and error-tracking tools fit the budget and hosting environment. Do not add a monitoring stack that the team cannot operate.

---

# 19. AI coding-agent operating rules

These rules apply to every prompt sent to a coding agent.

## 19.1 Before coding

The agent must:
1. Read this specification and the relevant existing project files.
2. Inspect the current folder structure and package versions.
3. Identify the feature's dependencies and affected modules.
4. Explain the proposed implementation plan and any architectural trade-offs.
5. Identify data-model, API, socket-event, security, performance, and failure-handling implications.
6. Ask for clarification when a decision materially changes architecture or product behavior; do not invent a hidden requirement.
7. Avoid replacing existing working architecture without a clear reason and explicit approval.

## 19.2 During implementation

The agent must:
- Follow the existing architecture and naming conventions.
- Use TypeScript strict typing.
- Reuse existing constants, utilities, schemas, and shared components.
- Avoid duplicated logic and unnecessary boilerplate.
- Follow all five SOLID principles pragmatically (Section 12.4) without introducing unnecessary abstraction or DI frameworks.
- Define and enforce explicit Request and Response DTOs (Section 12.5); never pass raw request objects into services/repositories or expose Mongoose documents directly.
- Validate all external inputs.
- Enforce authorization on the server.
- Handle loading, error, empty, retry, and disconnect states.
- Consider concurrency, duplicate requests, idempotency, and failure recovery.
- Add unit/integration tests with the feature.
- Update API/socket documentation and environment examples when relevant.
- Avoid unrelated refactors.
- Never silently remove tests, lint rules, security controls, or type checks.
- Never hardcode secrets or production URLs.
- Never claim a test passed without running it and reporting the result.

## 19.3 After implementation

The agent must report:
- Files created/modified.
- What was implemented.
- Architecture and data-flow decisions.
- API routes and socket events added/changed.
- Validation and authorization behavior.
- Tests added and exact commands/results.
- Build/type/lint results.
- Known limitations and follow-up items.
- Any new environment variables or infrastructure changes.

## 19.4 Feature prompt template

Use this template for each feature prompt:

```text
Read the project's engineering specification first.

Feature:
[Describe the exact feature and user outcome.]

Product reference:
[Name real-world products/patterns to study. Explain which interaction
patterns are relevant. Do not copy proprietary branding/assets.]

Scope:
[Included behavior and explicit exclusions.]

Architecture:
[Relevant frontend modules, backend modules, data flow, Redis/MongoDB
responsibilities, background jobs, and failure behavior.]

Data model:
[Collections, fields, indexes, constraints, retention, and migration needs.]

API contract:
[Routes, methods, request/response schemas, status codes.]

Socket contract:
[Event names, directions, payloads, acknowledgements, authorization,
room scope, ordering/versioning, and reconnect behavior.]

UI/UX:
[Screen states, component hierarchy, responsive behavior, design tokens,
accessibility, loading/error/empty/offline states.]

Security:
[Authentication, authorization, validation, rate limits, CSRF/XSS concerns,
and sensitive-data handling.]

Performance:
[Expected traffic, caching, pagination, batching, rendering concerns,
API-call reduction, and measurable targets.]

Testing:
[Unit, integration, socket, frontend component, E2E, and failure-path tests.]

Acceptance criteria:
[Concrete observable outcomes.]

Implementation rules:
- Follow the engineering specification.
- Inspect existing code before changing it.
- Do not make unrelated changes.
- Do not invent architectural decisions.
- Add tests with the implementation.
- Run relevant tests, type checks, lint, and builds.
- Report exact results and remaining risks.
```

---

# 20. Definition of Done

A feature is not complete merely because its happy path works.

A feature is complete only when applicable items below are satisfied:

- [ ] Acceptance criteria are implemented.
- [ ] UI follows the approved design system and works responsively.
- [ ] Loading, empty, error, offline, and reconnect states are handled.
- [ ] Inputs are validated on the server using explicit Request DTOs (Section 12.5).
- [ ] Responses use explicit Response DTOs or documented response contracts without exposing persistence models (Section 12.5).
- [ ] Code adheres to SOLID principles without unnecessary abstraction (Section 12.4).
- [ ] Authentication and authorization are enforced server-side.
- [ ] Duplicate/retry/concurrency behavior is considered.
- [ ] Database queries and indexes are appropriate.
- [ ] Socket events are typed, documented, and scoped correctly.
- [ ] Errors are handled consistently.
- [ ] Unit tests are added.
- [ ] Integration tests are added where applicable.
- [ ] E2E tests are added for critical user journeys.
- [ ] Type checks, lint, tests, and builds pass.
- [ ] Logs do not expose secrets or sensitive content.
- [ ] Documentation and environment examples are updated.
- [ ] No placeholder code or unreported known defects remain.

---

# 21. Delivery checklist

## Product functionality
- [ ] Registration, login, logout, refresh, and session management.
- [ ] User profile and preferences.
- [ ] Create/join/leave rooms.
- [ ] Room membership and role-based permissions.
- [ ] Create/edit/publish/close polls.
- [ ] One-vote-per-user enforcement.
- [ ] Live result updates.
- [ ] Chat send and receive.
- [ ] Typing indicators.
- [ ] Chat history with pagination.
- [ ] Edit/delete own messages.
- [ ] Notification mute preferences.
- [ ] Reconnection and state recovery.

## Engineering
- [ ] Frontend Atomic Design structure.
- [ ] Backend modular repository/layered structure.
- [ ] MongoDB Atlas configured.
- [ ] Redis and background job flow configured.
- [ ] Vote persistence/recovery design tested.
- [ ] JWT refresh rotation and revocation tested.
- [ ] API and Socket.IO contracts documented.
- [ ] Unit, integration, E2E tests.
- [ ] Load tests and measured results.
- [ ] Lint, formatting, strict type checks.
- [ ] CI/CD workflows.
- [ ] Logging, health checks, error monitoring.
- [ ] Security review.
- [ ] README and technical report.
- [ ] Frontend deployed to Vercel.
- [ ] Backend deployed to Render.
- [ ] Production smoke test completed.

---

# 22. Decisions that must be made explicitly before the related feature

This document establishes standards, but it intentionally does not pretend every implementation detail is already decided. Create explicit architecture notes/ADRs for decisions such as:

1. Final product name, domain, logo, and visual identity.
2. Final frontend styling/component library. **Partially decided:** Tailwind CSS ([ADR 0004](./ADR/0004-frontend-styling-tailwind-css.md)) and Radix UI ([ADR 0005](./ADR/0005-accessible-component-primitives-radix-ui.md)) are accepted; icon library and final visual identity remain pending.
3. Mongoose versus native MongoDB driver. **Decided:** Mongoose ([ADR 0001](./ADR/0001-mongodb-access-layer-mongoose.md)).
4. Redis provider/client and queue/stream approach. **Partially decided:** `node-redis` ([ADR 0002](./ADR/0002-redis-client-node-redis.md)) and BullMQ ([ADR 0003](./ADR/0003-background-job-processing-bullmq.md)) are accepted; managed Upstash Redis is configured for rate limiting, token revocation, and ephemeral state, while vote-queue persistence SLA remains pending voting design.
5. Exact vote durability and acknowledgement contract. **Baseline defined, final contract pending:** See [ADR 0009](./ADR/0009-vote-acknowledgement-and-durability-strategy.md).
6. Poll vote-change and anonymous-voting rules.
7. Room privacy, invitations, roles, and moderation rules.
8. JWT cookie strategy and CSRF mechanism for the actual Vercel/Render domains. **Decided:** See [ADR 0008](./ADR/0008-cross-origin-authentication-and-csrf-strategy.md) (`Accepted`).
9. Chat deletion/retention policy.
10. Error tracking and metrics provider.
11. CI deployment gates and rollback process.
12. Load-test targets and what “thousands of users” means for this application.
13. Transactional email delivery, Redis-backed auth rate limiting, and temporary email OTP storage. **Decided:** Brevo Transactional Email HTTPS API via native `fetch` ([ADR 0014](./ADR/0014-brevo-http-api-transactional-email.md), superseding Nodemailer/SMTP in [ADR 0010](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)), centralized `node-redis` Lua rate limiting ([ADR 0010](./ADR/0010-email-otp-delivery-and-rate-limiting-strategy.md)), and temporary email OTP challenges stored in Redis via atomic Lua scripts ([ADR 0011](./ADR/0011-redis-temporary-email-otp-storage.md)).

Testing stacks are also documented in [ADR 0006](./ADR/0006-backend-testing-vitest-supertest.md) (Vitest + Supertest) and [ADR 0007](./ADR/0007-frontend-testing-vitest-rtl-msw.md) (Vitest + React Testing Library + MSW + Playwright).

For significant choices, create a short Architecture Decision Record (ADR) containing:
- Context/problem.
- Options considered.
- Decision.
- Reasons and trade-offs.
- Consequences.
- Date/status.

Do not silently change a settled decision. Update the ADR and this specification when the architecture changes.

---

# 23. Final engineering principle

We are building this as a production-oriented application, not as a throwaway demo. That does not mean adding every possible tool or designing for millions of users before measuring anything.

It means:
- Correctness before cleverness.
- Security from the beginning.
- Clear architecture and contracts.
- Durable handling of important data.
- Measurable performance.
- Automated tests from the first feature.
- Observability and recoverability.
- A polished, accessible user experience.
- AI-generated code that is reviewed, tested, and understood.

**The coding agent is an implementation assistant. The engineering specification, architecture decisions, acceptance criteria, and test results govern the project.**
