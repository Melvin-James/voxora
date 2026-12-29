# Voxora Frontend

The client-side web application for **Voxora**, responsible for delivering a responsive, accessible, real-time polling and room-based chat experience.

For full frontend requirements, standards, and architectural rules, refer to [docs/PROJECT_SPECIFICATION.md](../docs/PROJECT_SPECIFICATION.md).

## Responsibility and Scope

- Render the interactive user interface across desktop, tablet, and mobile viewports.
- Manage client-side user flows for registration, login, session lifecycle, user profile, and notification preferences.
- Provide room creation/joining, poll creation and lifecycle views, single-choice voting, and live result updates.
- Deliver real-time room chat with cursor-paginated history, message editing/deletion, typing indicators, and ephemeral presence.
- Handle loading, empty, error, offline, reconnecting, and optimistic-update reconciliation states without treating client state as an authorization or durability boundary.
- Deployed as a static/SPA frontend on **Vercel**, communicating with the backend over HTTPS and WebSockets (`WSS`) with credentialed cross-origin requests where required.

## Planned Technology Stack

- **Core:** React, TypeScript (strict mode), Vite, React Router
- **State & Data Fetching:** Redux Toolkit, RTK Query
- **Real-Time Transport:** Socket.IO Client
- **Forms & Validation:** React Hook Form, Zod
- **Styling & UI Library:** CSS Modules or a consistently chosen styling system, plus an accessible component/icon library (final choices pending ADR and UI direction approval)
- **Testing:** Vitest, React Testing Library, MSW (Mock Service Worker), Playwright

## Architecture Overview

The frontend follows an **Atomic Design** structure combined with feature-based organization while avoiding unnecessary abstraction:

- **UI hierarchy (`components/`):** `atoms`, `molecules`, `organisms`, and `templates`, composed by page/route modules.
- **Feature modules (`features/`):** Domain-focused slices/components for `auth`, `rooms`, `polls`, `voting`, `chat`, `notifications`, and `profile`.
- **Application setup (`app/`):** Redux store configuration, router with route-level lazy loading (`React.Suspense`), providers, and public frontend configuration.
- **Design system (`styles/`):** Centralized design tokens (CSS variables for color, typography, spacing, radii, elevation, breakpoints, and interaction states), global styles, and themes.
- **State separation:**
  - **RTK Query** manages server-owned data (profiles, rooms, polls, poll history, paginated messages).
  - **Redux slices** hold genuinely shared client state (UI preferences, active room context, notification settings, shared transient state).
  - **Local component state** handles isolated UI interactions.
  - **Socket.IO Client** serves as a real-time transport that reconciles incoming events with RTK Query caches and Redux state rather than creating an uncontrolled duplicate store.

## Development Setup

**Status: Pending.**

The frontend application has not been initialized yet. Installation, local development scripts, and environment configuration (public `VITE_*` variables only; never backend secrets) will be documented here when scaffolding begins.

## Testing

**Status: Pending.**

Planned frontend test suites include:

- Component, hook, and utility tests with Vitest and React Testing Library
- Redux slice and RTK Query cache/invalidation behavior tests
- API integration and error/reconnect state tests with MSW
- Accessibility verification for key user workflows
- End-to-end browser tests with Playwright

## Related Documentation

- [Project & Engineering Specification](../docs/PROJECT_SPECIFICATION.md)
- [Architecture Overview](../docs/ARCHITECTURE.md)
- [API Documentation](../docs/API_DOCUMENTATION.md)
- [Socket.IO Events](../docs/SOCKET_EVENTS.md)
