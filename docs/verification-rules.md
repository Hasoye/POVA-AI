# Verification rules

Implemented in `src/lib/verification/rules.ts` (defaults) and `engine.ts` (application). Rules are **versioned** (PRD §45); the active version lives in `verification_rule_versions`, and every result stores `rule_version`. Current default: **`2026.11.1`**.

## Verdicts (PRD §32)

| Verdict | Produced when |
|---|---|
| **Verified by Manufacturer** | Would be Strong Match **and** a manufacturer-controlled mechanism returned `verified` for this unit. Never from image similarity. The AI cannot propose it (rejected by schema). |
| **Strong Match** | Variant identified, ≥1 verified trusted reference, minimum evidence met, best comparison is a *strong* match to a *current* or *previous-in-circulation* version, no unresolved conflicts or review floors, no critical/major findings, fewer than 2 moderate findings. |
| **Review Recommended** | Any review floor: 1 major finding, ≥2 moderate findings, packaging version not confirmed, unresolved conflict, partial match to an actionable counterfeit pattern, missing category-required check; or a would-be Major Mismatch resting only on poor-quality evidence. |
| **Major Mismatch** | ≥1 critical finding, or ≥2 major findings. |
| **Unable to Verify** | Product unsupported / not identified / variant ambiguous; no usable images (incl. barcode-only); no verified trusted reference; malformed AI output; no packaging or text comparison possible. |

Evaluation order: identity → image quality → trusted references → AI output validity → deterministic signals → conflict resolution → counterfeit intelligence → minimum evidence → decision.

## Source trust (PRD §12)

| Tier | Source type | Counts as genuine reference |
|---|---|---|
| 1 | manufacturer | yes |
| 2 | manufacturer_security | yes |
| 3 | internal_verified | yes |
| 4 | official_brand | yes (tiers 1–4 = "strong" for confidence) |
| 5 | authorized_distributor | yes (supporting) |
| 6 | product_database | yes (supporting) |
| 7 | social_media | **no** |
| 8 | user_submission | **no** |
| 9 | other | **no** |

Only references with status `verified` are used. Verification requires a reviewer/admin (DB-enforced).

## Mismatch severity (PRD §27)

Severity is set by the rule table per field, **not** by the AI. For a field the rules don't know, the AI's severity is capped at `moderate`.

- **Critical:** brand, manufacturer, barcode belongs to another product, manufacturer verification failed, strong match to a *confirmed* counterfeit pattern not explained by legitimate packaging
- **Major:** product name, variant, net content, packaging structure, cap/container, seal/security mark, ingredients, manufacturer address, safety text, warnings, serial format, strong match to a *corroborated* pattern
- **Moderate:** layout, image position, typography, colours, logo, logo position, label proportions, instructions, claims, wording, spelling, batch/expiry format, unknown barcode
- **Minor (never negative alone, dropped):** print position, lighting colour, photography, print tolerance, wear/damage

## Counterfeit Intelligence (PRD §19)

Only `corroborated` and `confirmed` patterns affect verdicts. `reported`/`under_review` matches are logged as discarded and, if strong, escalate for review — they can never produce Major Mismatch.

## Confidence (PRD §33)

Separate from verdict; never a percentage.

- **High:** ≥3 independent check groups, best reference tier ≤4, evidence quality good, no unresolved conflicts, AI confidence not low
- **Low:** evidence quality poor, or best reference tier >4, or <2 groups, or AI confidence low; always Low for Unable to Verify
- **Moderate:** otherwise
- Deterministic critical findings (barcode/manufacturer) lift Low → Moderate.

## High-risk categories (PRD §4)

`medicine`: requires identity, packaging, text **and** production (batch/expiry) checks or the result is at most Review Recommended; Strong Match confidence is capped at Moderate; a safety notice is always shown unless manufacturer-verified.

## Human review triggers (PRD §55)

Malformed AI output · AI confidence low · AI proposal differs from final verdict by 2 steps · strong match to an unverified pattern · trusted sources contradict (e.g. manufacturer verified but major findings) · counterfeit pattern vs legitimate packaging unresolved · closest packaging version is retired/unknown · major mismatch on poor evidence.

## Missing barcode (locked 2026-11-22)
- There is no manual barcode entry. Barcodes are only read from product photos.
- A barcode supports product identification; it does not prove authenticity. A missing barcode alone never lowers the verdict or confidence. Strong Match / High stay possible when the remaining trusted evidence supports them.
- Verified by Manufacturer still requires direct manufacturer-backed verification.
- User-facing check: **Barcode — Not available** · "We couldn't read a barcode from the provided photos."
- Capture shortcut "Verify with the evidence we have": only after ≥2 unsuccessful barcode photos, only when the barcode is the sole missing evidence, and never when the barcode is needed to identify the exact variant or resolve a conflict between photos (`barcodeNeed` in `src/lib/server/scans.ts`).
