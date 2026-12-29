# 0004: Frontend Styling — Tailwind CSS

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

`docs/PROJECT_SPECIFICATION.md` (Section 2.1, Section 16, and Section 22) requires selecting a single consistent frontend styling approach across the React + TypeScript + Vite application while enforcing centralized design tokens (colors, typography, spacing, radii, shadows, focus states) and responsive layouts.

## Alternatives Considered

- **Option A — Tailwind CSS (v4 with `@tailwindcss/vite`):** Utility-first styling integrated directly into Vite's build pipeline, paired with CSS custom properties (`@theme` / `:root` design tokens) for consistent visual tokens, responsive breakpoints, and accessible focus rings.
- **Option B — CSS Modules:** Strong local scoping with zero runtime overhead, but requires writing and maintaining boilerplate class files and responsive utilities manually across Atomic Design layers.
- **Option C — CSS-in-JS runtime libraries:** Adds runtime styling overhead and React 19/SSR complexity without clear benefit over utility CSS.

## Decision

Standardize on **Tailwind CSS** (configured with the official `@tailwindcss/vite` Vite plugin) as the sole frontend styling system. CSS Modules and secondary styling frameworks will not be used.

## Consequences and Trade-offs

- **Pros:** Rapid, consistent responsive design across desktop/tablet/mobile, zero runtime CSS-in-JS cost, clean integration of CSS custom-property design tokens from Section 16.2 of `PROJECT_SPECIFICATION.md`, and minimal dead CSS in production bundles.
- **Cons / Trade-offs:** Long utility strings can reduce JSX readability if components are not decomposed properly; requires discipline to map colors/spacing to design tokens rather than scattering arbitrary hex values.
- **Risk Mitigation:** Define foundational design tokens as CSS variables in `frontend/src/styles/`, expose semantic theme tokens to Tailwind via `@theme`, keep custom CSS minimal, and encapsulate reusable UI variants in Atomic Design components (`atoms/`, `molecules/`).

## Implementation Implications

- Install `tailwindcss` and `@tailwindcss/vite` in `frontend/package.json` and register `tailwindcss()` in `frontend/vite.config.ts`.
- Maintain a single global stylesheet entry importing `@import "tailwindcss";` alongside design tokens and accessible base/focus rules.
- Enforce consistency through ESLint/Prettier and code review (no CSS Modules, no inline arbitrary color proliferation).
