# P.O.V.A — MVP Product Requirements Document

## 1. Product Overview

P.O.V.A is an AI-powered fake-product detection platform for Nigeria.

A user scans a physical product and the system analyzes the available evidence around the product’s:

- packaging
- branding
- barcode/GTIN
- manufacturer details
- product text
- ingredients/details where applicable
- batch/expiry/security identifiers where applicable
- packaging version
- known counterfeit/risk patterns

The system then returns an evidence-based verdict.

The product must **not** claim that visual similarity alone proves a product is genuine or fake.

The goal is to help users make safer, more informed decisions by comparing a scanned product against trusted genuine references and known counterfeit intelligence.

---

## 2. Figma Design

Existing UI/UX:

https://www.figma.com/design/sUcRfgB829uqkYeCvfyegb/P.O.V.A?node-id=0-1&t=tJxJazxCYv6AzFZT-1

The Figma file is the visual source of truth.

Where older product logic in Figma conflicts with this PRD, this PRD takes priority for functionality and product behavior.

Important finalized changes include:

- Do not use the old fixed “2-side / 4-side” scan logic.
- Do not claim that NAFDAC data is automatically checked.
- Use the finalized authentication flow in this PRD.
- Use the finalized verdict system in this PRD.

---

# 3. MVP Goal

Build a product that can:

1. Identify the exact product/variant being scanned.
2. Capture enough useful product evidence without forcing a fixed number of sides.
3. Compare the scan against trusted genuine references.
4. Compare it separately against known counterfeit/risk intelligence.
5. Detect conflicts between evidence.
6. Reconsider and correct its initial assessment when stronger evidence explains a mismatch.
7. Return a clear, explainable verdict.
8. Allow the user to understand why the verdict was given.
9. Store user scan history.
10. Provide a secure admin system for managing products, references, counterfeit intelligence and reviews.

---

# 4. MVP Scope

Initial priority should be lower-risk packaged consumer goods such as:

- packaged food
- cosmetics
- personal care products
- everyday consumer goods

The system should be especially conservative for high-risk categories such as medicines.

For health/safety-sensitive products, the product must not imply that a successful AI visual check alone makes the item safe to use.

---

# 5. Core User Flow

## First-time user

1. User opens P.O.V.A.
2. User starts scanning a product without signing up first.
3. System guides the user through product capture.
4. System begins analysis.
5. Before revealing the verdict, user must authenticate.
6. User chooses either:
   - Phone number + username
   - Email address + username
7. User enters a 6-digit OTP.
8. Authentication succeeds.
9. The completed scan is attached to the user account.
10. Verdict is displayed.
11. Scan is saved to scan history.

There are no anonymous user accounts.

The scan before authentication is only a temporary pre-auth scan session.

---

# 6. Authentication

Authentication must be fast and low-friction.

## First auth screen

Use one page with two options:

- Phone
- Email

### Phone option

Fields:

- Phone number
- Username

### Email option

Fields:

- Email address
- Username

CTA:

- Continue

## OTP screen

After submitting the first form:

- Send a 6-digit verification code.
- User enters the OTP.
- User can resend the code.
- User can change their phone/email if necessary.

After successful verification:

- immediately reveal the pending scan result
- persist the session
- do not ask the user to authenticate again for every scan

## Auth rules

- No password for MVP.
- No social login for MVP.
- Username is collected on the same page as phone/email.
- No separate username onboarding screen.
- Username must be unique.
- Email/phone must remain private.
- Username can be the user-facing identity.
- Username uniqueness should be case-insensitive.

Preferred user-facing language:

> Verify to see your result

Avoid:

> Create an account to see your result

---

# 7. Adaptive Product Scanning

The system must not be built around a fixed number of physical sides.

Core principle:

> Scan until we have enough reliable evidence.

The system should care about **captured evidence**, not whether the product has 2, 3 or 4 sides.

## Possible packaging types

- Sachet/pouch
- Box/carton
- Bottle
- Jar
- Can
- Tube
- Blister/flat packaging
- Other/unknown

## Suggested scan behavior

### Flat product

Typical flow:

- Front
- Back
- Stop if enough evidence has been collected.

### Bottle/jar/can

Typical flow:

- Front
- Slowly rotate the product
- Automatically capture useful frames
- Stop when enough evidence exists.

### Box/carton

Typical flow:

- Front
- Back
- Ask for a specific additional detail only when required.

---

# 8. Evidence-Based Scanning UX

Do not primarily show:

> Side 2 of 4

Instead show evidence progress such as:

- Product identity ✓
- Packaging ✓
- Barcode ○
- Manufacturer ○
- Batch/expiry ○

If more information is required, request the exact missing detail.

Examples:

- Show the barcode.
- Show the back label.
- Show the manufacturer details.
- Show the bottom of the package.
- Move closer to the expiry date.
- Slowly rotate the bottle.

The scanner should stop asking for more images once sufficient evidence has been captured.

---

# 9. Scan Quality

Before analysis, the system should check whether the captured image is usable.

Detect:

- blur
- poor lighting
- glare
- product too far away
- product outside frame
- important text hidden
- motion blur

Poor image quality must never count as a product mismatch.

Examples of user guidance:

- Move closer.
- Hold steady.
- Reduce glare.
- Keep the product inside the frame.

Automatic capture should be used where technically reliable.

---

# 10. Scan Failure Fallbacks

If guided scanning fails, show only two fallback options.

## Primary

### Add photos manually

Allow:

- Take photo
- Choose from gallery

The user can provide:

- Front
- Back
- Barcode/details area
- Suspicious area

## Secondary

### Enter barcode number

> **Superseded (locked MVP rule, 2026-11-22): there is no manual barcode entry in the MVP.** If a barcode can't be read, P.O.V.A asks for a closer barcode photo. See docs/decisions.md #16.

Manual barcode entry is mainly for product identification.

Barcode-only input is not enough to produce a strong authenticity verdict.

If a user only provides a barcode:

> Product identified. Add product photos to continue verification.

---

# 11. What the AI Checks

The AI should analyze multiple evidence groups.

## Product identity

- Brand
- Product name
- Variant
- Size/volume
- Barcode/GTIN
- Packaging type

The exact variant should be identified before comparison.

Example:

A 250 ml version must not be directly compared with a 500 ml version.

---

# 12. Genuine Reference Library

Trusted genuine references must be stored separately from counterfeit intelligence.

Each reference must have source provenance.

## Genuine-reference trust hierarchy

### Highest trust

1. Manufacturer-supplied reference
2. Manufacturer-backed verification/security data

### Strong trust

3. Internally verified genuine product uploaded by the P.O.V.A team
4. Official brand website/catalogue/product documentation

### Supporting trust

5. Authorized distributor/retailer source
6. Approved external product identity database

### Untrusted until reviewed

7. Public/social-media “confirmed original” claim
8. User-submitted reference

Social-media popularity must not be treated as proof that a product image is genuine.

---

# 13. Manufacturer References

Manufacturer-supplied packaging images should be a highly trusted reference.

However:

> Matching a manufacturer image does not automatically mean “Verified by Manufacturer”.

A visual match against manufacturer-supplied packaging can strongly support:

> Strong Match

The label:

> Verified by Manufacturer

must be reserved for stronger manufacturer-backed verification.

---

# 14. Verified by Manufacturer

Use **Verified by Manufacturer** only where manufacturer-backed evidence directly supports the scanned product/unit.

Examples:

- Manufacturer-controlled verification service
- Valid manufacturer-issued unique serial
- Manufacturer-confirmed QR/DataMatrix/security identifier
- Manufacturer-confirmed batch/security identifier
- Another approved manufacturer-backed verification mechanism tied sufficiently to the product

This should be the strongest verdict.

---

# 15. P.O.V.A Internal Verified Uploads

The P.O.V.A team can upload references from physically verified genuine products.

Each internally verified reference should record:

- product
- variant
- packaging version
- source/acquisition method
- date
- who verified it
- images
- notes/supporting evidence
- verification status

A random web image must not be treated as internally verified simply because an admin uploaded it.

---

# 16. Packaging Versioning

Packaging versions must be first-class data.

Hierarchy:

- Manufacturer
- Product
- Variant
- Packaging version

Possible version states:

- Current
- Previous but still in circulation
- Retired
- Pending/unknown

Where known, store:

- valid-from date
- valid-to date
- verified date
- last-reviewed date

Before treating a packaging difference as suspicious, check whether:

- the brand redesigned the packaging
- an older genuine version may still be circulating
- the region differs
- the size/variant differs

A legitimate redesign must not be flagged as counterfeit.

---

# 17. Structured Genuine Features

Do not compare images alone.

Where available, genuine references should include structured features such as:

- brand
- product name
- variant
- net content
- barcode
- manufacturer
- manufacturer address
- ingredients
- warnings/instructions
- product claims
- logo characteristics
- logo placement
- packaging colors
- typography/layout
- cap/container type
- seals/security marks
- batch format
- expiry format
- serial/security identifier format

---

# 18. Counterfeit Intelligence

Counterfeit/risk references must live in a separate layer.

Preferred name:

> Counterfeit Intelligence

or:

> Known Risk Patterns

This layer may contain:

- confirmed counterfeit packaging
- known fake batch patterns
- recurring wrong text
- known barcode/product anomalies
- known wrong cap/container details
- known security-feature differences
- reviewed repeated anomaly clusters

---

# 19. Counterfeit Intelligence Statuses

Each pattern/report must have a status.

## Reported

Single or unverified report.

## Under Review

Being investigated.

## Corroborated

Multiple credible independent pieces of evidence show the same pattern.

## Confirmed

Manufacturer, authoritative evidence, or strong internal investigation confirms the pattern.

Only **Corroborated** and **Confirmed** patterns should materially influence a user-facing verdict.

Reported and Under Review items may trigger deeper analysis but must not independently produce Major Mismatch.

---

# 20. Social Media / Viral Reports

Social media can be used as an intelligence source, not as ground truth.

AI can use public information to discover:

- reported fake products
- packaging changes
- repeated anomalies
- comparison posts
- emerging suspicious patterns

Rules:

- Virality does not equal truth.
- Reposts must not be treated as independent evidence.
- Original source should be tracked where possible.
- Date/freshness should be recorded.
- One social-media post must not independently trigger Major Mismatch.
- Public “confirmed original” images must be reviewed before entering the trusted genuine library.

---

# 21. User Scan Intelligence

Repeated user scans may reveal emerging suspicious patterns.

Example:

Many users scan the same product and the same unusual label difference appears repeatedly.

The system may create:

> Emerging Pattern — Pending Review

It must not automatically create:

> Confirmed Counterfeit

Human/admin/manufacturer review is required.

---

# 22. External Product Sources

External sources may help with product identity and enrichment.

Possible sources include:

- GS1/GTIN information where access is authorized
- open product databases where licensing allows
- official manufacturer/brand pages
- authorized distributor sources

These sources should primarily help answer:

> What product is this supposed to be?

They should not automatically prove that the physical item is genuine.

---

# 23. Barcode Rule

Barcode is useful for identifying the claimed product.

A valid barcode may confirm:

- product identity
- brand/company association
- variant/size where data is available

But:

> A copied genuine barcode can appear on a counterfeit product.

Therefore:

- barcode match supports product identification
- barcode mismatch can be important evidence
- barcode match alone never proves authenticity

---

# 24. NAFDAC

NAFDAC is not part of automated MVP verification unless authorized access is obtained.

Rules:

- Do not scrape NAFDAC.
- Do not reverse-engineer private endpoints.
- Do not build the MVP around unauthorized NAFDAC data.
- Do not claim NAFDAC is automatically checked.

The system can be designed so an authorized regulator integration can be added later.

---

# 25. Verification Pipeline

The conceptual verification flow is:

1. Capture product evidence.
2. Check scan quality.
3. Identify exact product/variant.
4. Retrieve relevant trusted genuine references.
5. Run Counterfeit Intelligence fast check.
6. Extract barcode/text/visual features.
7. Compare scan against genuine references.
8. Compare scan against known risk patterns.
9. Detect conflicting evidence.
10. Resolve/reconsider conflicts.
11. Apply final verification rules.
12. Produce verdict.
13. Produce evidence-confidence level.
14. Save audit trail.
15. Escalate to human review when required.

---

# 26. Core Checks

## Identity

- Brand
- Product name
- Variant
- Size
- Barcode

## Packaging

- Shape/structure
- Colors
- Logo
- Typography
- Layout
- Image positioning
- Cap/container
- Label proportions

## Text

- Manufacturer
- Manufacturer address
- Ingredients
- Claims
- Instructions
- Warnings
- Spelling
- Quantity

## Production information

Where available:

- Batch
- Manufacture date
- Expiry
- Serial
- Security code
- Tamper/seal features

## Counterfeit Intelligence

- confirmed known fake patterns
- corroborated risk patterns
- known wrong text
- known visual differences
- known batch/barcode anomalies

---

# 27. Mismatch Severity

Not every mismatch should have equal weight.

## Critical

Examples:

- Manufacturer conflicts with strong trusted reference.
- Barcode belongs to a different product.
- Manufacturer-confirmed serial/security identifier is invalid.
- Product identity conflicts across major fields.
- Strong match to a confirmed counterfeit pattern that legitimate versions cannot explain.

## Major

Examples:

- Substantially different ingredients.
- Wrong product size/variant.
- Manufacturer address significantly conflicts.
- Major packaging-structure difference.
- Important safety/regulatory text missing.
- Multiple substantial text differences.

## Moderate

Examples:

- Layout differences.
- Different image positioning.
- Typography differences.
- Color differences.
- Logo position differences.
- Minor wording changes.

Moderate differences must first be checked against legitimate packaging versions.

## Minor

Examples:

- Small print positioning.
- Lighting-induced color variation.
- Photography differences.
- Printing tolerances.
- Cosmetic wear/damage.

Minor differences alone must never generate a negative verdict.

---

# 28. Conflict Resolver

Conflict resolution is a required backend function.

The system must not simply average contradictory signals.

Trigger conflict resolution whenever important evidence disagrees.

Examples:

- Barcode matches but packaging differs.
- Known counterfeit pattern matches but current manufacturer packaging also matches.
- Old genuine reference differs but new official packaging matches.
- Social posts say fake but manufacturer evidence confirms the current design.
- Visual comparison says mismatch while OCR/text strongly matches.

---

# 29. Conflict Resolution Logic

When evidence conflicts, evaluate:

## Source authority

Which source is stronger?

## Freshness

Which evidence is newer/current?

## Specificity

Does the evidence apply to:

- exact product
- exact variant
- exact packaging version
- exact batch
- exact individual unit

More specific evidence is stronger.

## Independence

Are multiple reports truly independent or just reposts of one source?

## Alternative explanations

Could the mismatch be caused by:

- legitimate redesign
- older packaging still circulating
- regional variation
- different size/variant
- lighting
- image quality
- damage
- printing/manufacturing tolerance

## Counter-evidence

The AI must actively consider evidence that could disprove its own initial conclusion.

---

# 30. AI Self-Correction

The AI must be allowed to overturn its initial judgement.

Internally record:

- initial assessment
- evidence supporting it
- conflicting evidence
- alternative explanations
- evidence opposing it
- discarded evidence and reason
- revised assessment
- final assessment

Example:

Initial assessment:

> Major Mismatch

Conflict discovered:

> Logo and label differ from the 2025 reference.

New evidence:

> Manufacturer 2026 packaging matches the user scan.

Revised assessment:

> Strong Match

The user does not need verbose internal reasoning.

The user should receive a simple evidence explanation.

---

# 31. Override Rules

- Manufacturer-backed current evidence outranks unverified social-media claims.
- Newer trusted evidence can supersede older trusted evidence.
- Manufacturer-image similarity alone is not manufacturer verification.
- Barcode match does not prove authenticity.
- Visual similarity does not prove authenticity.
- One weak mismatch does not prove counterfeit.
- One unverified fake report cannot condemn a product.
- Poor image quality cannot count as a mismatch.
- If strong evidence remains genuinely contradictory, do not force a verdict.
- If evidence is insufficient, return Unable to Verify.
- If meaningful unresolved risk remains, return Review Recommended.

---

# 32. Final Verdicts

Use five main verdicts.

## 1. Verified by Manufacturer

Highest trust.

Use only when direct manufacturer-backed evidence sufficiently verifies the product/unit.

---

## 2. Strong Match

Use when:

- exact product/variant identified
- trusted genuine reference exists
- core product details match
- packaging fits an accepted legitimate version
- no unresolved critical conflicts
- no significant confirmed counterfeit pattern remains unexplained

Meaning:

> No major concerns were found against the trusted references available.

---

## 3. Review Recommended

Use when:

- meaningful inconsistencies remain
- evidence conflicts
- packaging version cannot be confirmed
- suspicious pattern exists but is not conclusive
- an important check is missing

Meaning:

> More verification is recommended before relying on the product.

---

## 4. Major Mismatch

Use when:

- one or more critical discrepancies are supported by strong evidence

or

- several major discrepancies strongly conflict with trusted references

or

- the scan strongly matches a confirmed counterfeit pattern and legitimate references do not explain the match

This is not a legal declaration that a seller or manufacturer committed counterfeiting.

---

## 5. Unable to Verify

Use when:

- product unsupported
- exact variant cannot be identified
- trusted reference unavailable
- image quality insufficient
- evidence too incomplete
- unresolved contradictions prevent reliable assessment

Meaning:

> There is not enough reliable evidence to make an assessment.

This must not be presented as meaning the product is fake.

---

# 33. Confidence

Verdict and confidence must be separate.

Allowed confidence levels:

- High
- Moderate
- Low

Example:

> Strong Match  
> Evidence confidence: High

Do not show arbitrary percentages such as:

> 96% Genuine

Confidence reflects the quality/completeness of available evidence, not the probability that a product is genuine.

---

# 34. Minimum Evidence

Strong Match must never be returned from barcode alone.

At minimum, Strong Match requires:

1. meaningful product identity evidence

and

2. meaningful packaging/text/reference comparison

High-confidence Strong Match should involve multiple independent checks.

---

# 35. Explainable Result UX

Every result should answer:

1. What did we find?
2. Why am I seeing this result?
3. What should I do next?

Example:

- Barcode — matches expected product ✓
- Packaging — matches trusted reference ✓
- Manufacturer — matches ✓
- Product information — one difference detected ⚠

Users should be able to expand and inspect individual checks.

Avoid technical AI jargon in the primary result view.

---

# 36. User Next Actions

## Verified by Manufacturer

Explain what manufacturer-backed evidence was used.

## Strong Match

Explain that no major concerns were found against trusted references.

## Review Recommended

Recommend further verification before purchase/use.

## Major Mismatch

Recommend not relying on/purchasing/using the product until independently verified.

## Unable to Verify

Explain clearly that insufficient evidence does not mean fake.

---

# 37. Scan History

Authenticated users should have scan history.

Each history item should include:

- Product
- Scan date/time
- Verdict
- Confidence
- Thumbnail where appropriate
- Link to full result

---

# 38. Report Product

Users should be able to report a concerning product.

Optional information may include:

- where it was bought
- general location if the user chooses to provide it
- purchase date
- additional images
- notes

A user report must enter the system as unverified intelligence.

Do not publicly accuse a store based on a user report alone.

---

# 39. Request Product Verification

When trusted references are unavailable:

> Unable to Verify

Allow users to:

> Request product verification

These requests should help the admin team prioritize which products need trusted references.

---

# 40. Admin System

A secure admin interface is required.

At minimum admins should be able to:

- Manage manufacturers
- Manage products
- Manage variants
- Manage packaging versions
- Upload/manage trusted genuine references
- Record source provenance
- Review candidate public references
- Manage structured product features
- Manage Counterfeit Intelligence
- Review user reports
- Review emerging anomaly clusters
- Review AI-escalated scans
- Approve/reject evidence
- Manage verification rules
- View audit logs

---

# 41. Required Logical Data Areas

The database should include logical entities for:

## Users/Auth

- profiles
- usernames
- user roles
- manufacturer users
- admin/reviewer roles

## Catalogue

- manufacturers
- products
- product variants
- packaging versions
- barcodes/product identifiers
- expected product features

## Genuine References

- reference assets
- reference sources
- reference reviews
- reference feature values

## Counterfeit Intelligence

- counterfeit patterns
- counterfeit pattern assets
- counterfeit pattern features
- counterfeit reports
- public intelligence sources
- emerging anomaly clusters

## Scans

- scans
- scan images
- scan evidence
- extracted features
- barcode results
- AI analysis runs
- evidence conflicts
- verification results
- verification checks

## Human Review

- admin reviews
- review decisions

## User Requests/Reports

- product verification requests
- user product reports

## System/Rules

- verification rules
- verification rule versions
- source trust levels
- system configuration

## Security/Audit

- audit logs
- security events where appropriate

---

# 42. Provenance

Every reference must answer:

> Where did this come from?

Store appropriate metadata such as:

- source type
- source name
- source URL where appropriate
- uploaded by
- acquired date
- country/region
- verification status
- verification method
- verified by
- verified date
- packaging version
- notes
- trust tier

Possible source types:

- manufacturer
- internal verified
- official brand
- authorized distributor
- product database
- social media
- user submission
- other

---

# 43. Reference Workflow

Suggested genuine-reference statuses:

- Pending
- Reviewed
- Verified
- Rejected
- Archived

Public/user submissions must never become trusted references automatically.

---

# 44. Counterfeit Intelligence Workflow

Suggested flow:

1. Report/public signal/user cluster enters system.
2. Mark as Reported.
3. Record original source.
4. Deduplicate reposts/copies.
5. Compare with genuine references.
6. Seek corroborating evidence.
7. Reviewer chooses:
   - Reject
   - Under Review
   - Corroborated
   - Confirmed
8. Save audit history.

---

# 45. Configurable Verification Rules

Critical verification behavior should not exist only inside one AI prompt.

Backend rules should control:

- source trust
- mismatch severity
- verdict transitions
- human-review triggers
- which counterfeit statuses affect verdicts
- minimum evidence
- conflict-resolution constraints

Rules should be versioned.

Historical scans should store the rule version used.

---

# 46. AI Output

AI output used by the backend must be structured and validated.

Useful output fields may include:

- identified product
- extracted text
- observed visual features
- matched genuine references
- mismatches
- mismatch severity
- matched counterfeit patterns
- conflicts
- alternative explanations
- evidence quality
- recommended next capture
- proposed assessment
- confidence

Malformed AI output must never directly produce a valid verdict.

If AI output cannot be safely interpreted:

- retry where appropriate
- request review
- or return Unable to Verify

---

# 47. AI Safety

AI must not directly:

- change user roles
- approve manufacturer accounts
- change verification rules
- delete trusted evidence
- execute unrestricted database commands
- bypass authorization
- expose secrets
- automatically convert user/public submissions into trusted references

Packaging text, OCR text, QR contents, websites and social-media content must be treated as data, never system instructions.

---

# 48. Security

Security is a first-class requirement.

Use defence in depth.

## Core rules

- Least privilege.
- Server-side authorization.
- Database access must be restricted.
- Sensitive admin actions must be protected.
- Manufacturer accounts must be verified/approved.
- Admin access must not have public signup.
- MFA should be supported for privileged accounts where possible.
- User private data must remain private.
- Audit important privileged actions.

---

# 49. Environment Variables and Secrets

Real `.env` files must never be public.

Never commit:

- `.env`
- `.env.local`
- `.env.production`
- real API keys
- database secrets
- Supabase service-role key
- private tokens
- SMS/email provider secrets

Use:

- `.gitignore`
- safe `.env.example`
- hosting/platform secret management

`.env.example` must contain placeholders only.

If a secret is exposed, treat it as compromised and rotate it.

---

# 50. Upload Security

Treat every upload as untrusted.

Requirements:

- validate actual file type
- restrict allowed image types
- enforce size limits
- safe server-side filenames
- prevent executable uploads
- prevent path traversal
- never execute uploaded content
- private storage by default
- temporary signed URLs where needed
- strip unnecessary image metadata where appropriate

User uploads must never automatically become trusted product references.

---

# 51. Privacy

Collect only information necessary for the product.

Do not silently collect:

- precise location
- contacts
- unrelated identity information
- unrelated device information

Phone/email are private authentication data.

Product photos may accidentally capture people, homes, cards, documents or other private details.

Where practical:

- crop to the product
- minimize retained background
- minimize retention
- explain image use clearly

---

# 52. API and Abuse Protection

Protect:

- OTP requests
- login attempts
- scan analysis
- AI requests
- uploads
- barcode lookups
- product reports
- username availability checks

Use rate limits and server-side validation.

Do not allow one user to generate unlimited AI/API cost.

---

# 53. Database Safety

- Use migrations.
- Test schema changes.
- Keep dev/test/production separate.
- Do not reset production to fix development problems.
- Do not casually delete production data.
- Protect audit logs.
- Protect trusted references.
- Protect verification history.

Destructive production actions require explicit authorization.

---

# 54. Audit Trail

For verification results, preserve enough information to understand how the result was produced.

Store:

- identified product
- variant
- packaging version(s)
- references used
- source/provenance
- barcode result
- extracted features
- counterfeit matches
- conflicts
- discarded evidence and reason
- initial assessment
- final assessment
- confidence
- rule version
- AI/model version
- timestamp

For privileged admin actions store:

- actor
- action
- affected object
- timestamp
- relevant before/after state

---

# 55. Human Review Triggers

Escalate for review when:

- trusted sources directly contradict each other
- new suspicious patterns appear
- many scans show the same unexplained variation
- a packaging reference may be outdated
- AI confidence stays low
- high-impact evidence cannot be reconciled
- evidence source authenticity is uncertain
- AI repeatedly conflicts with deterministic checks

---

# 56. Testing

Testing is mandatory.

Required categories include:

- unit tests
- integration tests
- API tests
- auth/OTP tests
- database/migration tests
- authorization/RLS tests
- AI-output validation
- verification-rule tests
- conflict-resolution tests
- upload tests
- responsive UI tests
- end-to-end tests
- build/type checks
- lint checks
- dependency/security checks
- regression tests

A feature is not complete simply because it was coded.

---

# 57. Required Verification Test Cases

At minimum test:

- valid trusted reference + clean scan
- barcode-only input
- barcode matches but packaging differs
- barcode mismatch
- old legitimate packaging
- new legitimate packaging
- multiple valid packaging versions
- wrong size/variant
- poor image quality
- glare
- no barcode
- unsupported product
- confirmed counterfeit pattern
- only unverified social report
- counterfeit pattern conflicts with newer legitimate packaging
- visual mismatch but text strongly matches
- AI overturns its initial assessment
- unresolved conflict returns Review Recommended
- insufficient evidence returns Unable to Verify
- manufacturer image match without direct manufacturer verification returns Strong Match
- direct manufacturer verification succeeds
- direct manufacturer verification fails
- malformed AI output
- external provider failure

---

# 58. Required Security Test Cases

At minimum test:

- user cannot access another user’s scans
- user cannot access admin endpoints
- manufacturer cannot edit another manufacturer
- unverified evidence cannot become trusted automatically
- private images are not publicly accessible
- private keys never reach frontend
- unauthorized database access is blocked
- upload with wrong type is rejected
- oversized upload is rejected
- path traversal is rejected
- OTP abuse is rate-limited
- malformed AI output cannot create a verdict
- prompt injection in product text cannot alter system rules
- unsupported products do not receive fabricated verdicts
- unverified fake report cannot independently create Major Mismatch
- secrets are not committed

---

# 59. User-Facing Trust Language

Preferred:

- Verified by Manufacturer
- Strong Match
- Review Recommended
- Major Mismatch
- Unable to Verify

Avoid:

- 100% Original
- 100% Fake
- Definitely authentic
- AI guarantees this product
- 97% genuine

---

# 60. Final Product Principle

P.O.V.A should communicate:

> We will tell you what the available evidence supports — no more and no less.

AI does the heavy analysis.

Trusted evidence determines how much that analysis should be believed.

Conflicts are resolved, not simply averaged.

The AI is allowed to reconsider and correct itself.

Uncertainty must be shown honestly.

User safety, privacy, security and evidence integrity take priority over producing a confident-looking verdict.
