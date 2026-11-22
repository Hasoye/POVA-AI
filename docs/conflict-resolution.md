# Conflict resolution

Implemented in `src/lib/verification/engine.ts`. PRD §28–§31. Signals are **never averaged**: each conflict is either resolved by stronger evidence (and the losing evidence recorded as *discarded* with a reason) or left *unresolved*, which blocks a confident verdict.

## Self-correction record (PRD §30)

Every result's `audit` stores:

- `aiProposedAssessment` — what the AI suggested
- `initialAssessment` — the naive verdict from **all** findings pooled across every packaging version, before resolution
- `conflicts[]` — what disagreed and how it was resolved
- `discarded[]` — evidence set aside, with reason
- `finalAssessment` — the verdict after resolution

Example (tested): mismatches against the 2025 reference pool to `major_mismatch`; the scan strongly matches the 2026 manufacturer reference, so the 2025 differences are discarded as `legitimate_packaging_version` and the final verdict is `strong_match`.

## Resolution rules

| Conflict | Resolution |
|---|---|
| **Packaging differs from one version, matches another** | Pick the best comparison by: match strength → accepted state (current / previous in circulation) → fewest severe differences → most trusted source → newest. If it is a strong match to an accepted version, differences from other versions are discarded. Otherwise "packaging version could not be confirmed" → Review floor. |
| **Closest version is retired or unknown** | Review Recommended + escalate ("reference may be outdated"). |
| **Barcode matches, packaging differs** | Recorded; barcode match never cancels packaging findings (copied barcodes exist). |
| **Visual differs, OCR text strongly matches** | Unresolved. Packaging *major* findings are downgraded to moderate so visuals alone can't condemn; result is at most Review Recommended unless critical evidence exists. |
| **Confirmed/corroborated pattern matches AND an accepted version strongly matches** | Resolved in favour of legitimate packaging only if that version is **newer** than the pattern's status date, is not the version the pattern was observed against, and is backed by a tier ≤4 source. Otherwise unresolved → Review Recommended + escalate. Never forced. |
| **Pattern matches, no legitimate explanation** | Confirmed → critical; corroborated → major. |
| **Unverified (reported / under review) pattern matches** | Discarded as `pattern_status_not_actionable`; strong match escalates for review. |
| **Manufacturer verification succeeds but other trusted evidence shows major/critical findings** | Unresolved `trusted_sources_disagree`; findings decide the verdict; escalate. |
| **Mismatch seen only in unusable images** | Discarded as `image_quality`. Poor quality is never a mismatch. |
| **AI references an id it wasn't given** | Discarded as `unknown_reference`. |
| **Major mismatch on AI-only findings with poor evidence quality** | Downgraded to Review Recommended. |

## Override rules (PRD §31) → where enforced

| Rule | Enforced by |
|---|---|
| Manufacturer-backed current evidence outranks unverified social claims | Pattern status filter + trust tiers |
| Newer trusted evidence can supersede older | Version ranking + pattern freshness check |
| Manufacturer-image similarity ≠ manufacturer verification | Verified by Manufacturer requires `ManufacturerVerification.status = verified`; AI schema can't propose it |
| Barcode / visual similarity don't prove authenticity | Minimum-evidence rule; barcode-only → Unable to Verify |
| One weak mismatch / one unverified report can't condemn | Severity thresholds; pattern status filter |
| Poor image quality can't count as mismatch | Image-quality discard |
| Genuinely contradictory strong evidence → don't force | Unresolved conflicts → Review floor |
| Insufficient evidence → Unable to Verify | Early exits |
