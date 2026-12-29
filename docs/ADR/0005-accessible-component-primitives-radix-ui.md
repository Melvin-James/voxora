# 0005: Accessible Component Primitives — Radix UI

- **Status:** Accepted
- **Date:** 2026-12-29

## Context / Problem

Voxora requires interactive UI controls (dialogs/modals, menus, popovers, tooltips, switches, tabs, and form controls) that satisfy keyboard navigation, focus management, screen-reader ARIA semantics, and responsive behavior (`docs/PROJECT_SPECIFICATION.md`, Section 4.1 and Section 16.3).

## Alternatives Considered

- **Option A — Radix UI Primitives:** Unstyled, headless, WAI-ARIA compliant React primitives (`radix-ui`) that give full control over visual design with Tailwind CSS while handling focus traps, Escape/arrow keyboard navigation, portals, and ARIA attributes.
- **Option B — Full Styled Component Libraries (e.g., MUI, Ant Design, Chakra):** Accelerate initial UI appearance, but impose heavy opinionated styling/theming systems that conflict with Tailwind-first design tokens and increase bundle size.
- **Option C — Custom Hand-Rolled Interactive Primitives:** Avoids external dependencies, but risks subtle accessibility, focus-restoration, and keyboard regressions on complex widgets.

## Decision

Standardize on **Radix UI** (`radix-ui`) for accessible interactive UI primitives, styled exclusively with **Tailwind CSS** and Voxora's design tokens inside Atomic Design components.

## Consequences and Trade-offs

- **Pros:** High baseline accessibility (focus management, keyboard support, ARIA roles/states), full visual flexibility with Tailwind CSS, and React 19 compatibility without fighting an external component library's theme layer.
- **Cons / Trade-offs:** Primitives are unstyled out of the box, requiring explicit Tailwind styling and focus-ring styles for every wrapped component.
- **Risk Mitigation:** Wrap Radix primitives in clean Atomic Design wrappers under `frontend/src/components/` with reusable accessible variants and keyboard/accessibility tests.

## Implementation Implications

- Install `radix-ui` in `frontend/package.json` and establish an initial accessible component foundation (such as an accessible button/dialog or primitive wrapper) styled with Tailwind tokens.
- Pair Radix components with semantic HTML and visible `:focus-visible` styles.
- Validate interactive accessibility via React Testing Library and Playwright tests as features are implemented.
