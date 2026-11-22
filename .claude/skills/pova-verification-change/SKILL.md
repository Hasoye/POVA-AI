---
name: pova-verification-change
description: Use when changing P.O.V.A verdict logic, severity rules, conflict resolution, AI output schema or counterfeit-intelligence handling.
---

# Changing P.O.V.A verification behaviour

1. Find the PRD section (`docs/PRD.md` §25–§36, §45–§46) that the change implements. If none does, stop and add an entry to `docs/decisions.md` instead of coding it.
2. Prefer a rule change over a code change:
   - thresholds, severities, trust tiers, required checks → `src/lib/verification/rules.ts`
   - **bump `version`** (format `YYYY.MM.n`). Historical results keep their old `rule_version`.
   - production rules are activated by an admin via a new `verification_rule_versions` row (immutable).
3. Code changes go in `engine.ts`. Keep the order: identity → quality → trusted refs → AI validity → deterministic signals → conflict resolution → counterfeit intelligence → minimum evidence → decision.
4. Never let AI output set a verdict, a known field's severity, a pattern's status or "verified by manufacturer".
5. Any discarded evidence must be recorded with a `DiscardedEvidence.reason`; any conflict with `resolution`.
6. Add or update a test in `tests/verification/engine.test.ts` for the scenario, including the PRD §57 case it relates to.
7. Update `docs/verification-rules.md` and/or `docs/conflict-resolution.md`.
8. Run `npm run check`.
