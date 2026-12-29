# Architecture Decision Records (ADRs)

This directory stores **Architecture Decision Records (ADRs)** for **Voxora**.

ADRs document significant architectural and technical choices alongside the engineering baseline in [PROJECT_SPECIFICATION.md](../PROJECT_SPECIFICATION.md).

## Why ADRs Are Maintained

- Capture the context, evaluated options, rationale, trade-offs, and consequences behind important engineering decisions.
- Prevent implicit or accidental architectural drift across features and contributors.
- Provide clear historical context for why a given design or dependency was chosen.
- Ensure settled decisions are updated deliberately rather than silently bypassed during implementation.

## When a New ADR Is Required

Create a new ADR before implementing a feature whenever a decision materially affects system architecture, data durability, security, cross-module contracts, or operational behavior—including the open decisions listed in Section 22 of [PROJECT_SPECIFICATION.md](../PROJECT_SPECIFICATION.md):

- Final product identity and visual/design-system choices (styling system and component/icon library)
- MongoDB data-access choice (Mongoose vs. official MongoDB driver)
- Redis provider/client (`ioredis` vs. `node-redis`) and queue/stream strategy
- Vote durability, acknowledgement contract, and reconciliation behavior
- Poll rules (vote-change policy, anonymous voting) and room privacy/moderation rules
- Cross-origin JWT cookie transport and CSRF protection strategy for Vercel/Render
- Chat deletion and data-retention policy
- Observability, error-tracking, CI deployment gates, rollback process, and load-test targets
- Any proposal to replace or materially alter an existing settled architectural decision

## Naming Convention

Name ADR files sequentially using zero-padded numbers and lowercase kebab-case titles:

```text
NNNN-short-kebab-case-title.md
```

Examples:

- `0001-mongodb-client-selection.md`
- `0002-vote-durability-and-acknowledgement-contract.md`

Never reuse ADR numbers; if a decision changes later, create a new ADR and mark the earlier ADR as superseded.

## ADR Template

Use the following structure for each new ADR:

```markdown
# NNNN: Short Decision Title

- **Status:** Proposed | Accepted | Superseded by [NNNN](./NNNN-title.md) | Deprecated
- **Date:** YYYY-MM-DD

## Context / Problem

Describe the technical or product problem, constraints, and requirements driving this decision.

## Options Considered

- **Option A:** Brief description, pros, and cons.
- **Option B:** Brief description, pros, and cons.

## Decision

State the selected option clearly and unambiguously.

## Reasons and Trade-offs

Explain why this option was selected over the alternatives and what trade-offs are accepted.

## Consequences

List the resulting impacts on architecture, testing, security, operations, and future changes.
```

## Related Documentation

- [Project & Engineering Specification](../PROJECT_SPECIFICATION.md)
- [Architecture Overview](../ARCHITECTURE.md)
