# Figma fidelity — Flow 1

Figma file `sUcRfgB829uqkYeCvfyegb`. The Figma MCP allowance (Starter plan) ran out partway through inspection.

**What was inspected**
- the full design spec for the desktop landing page;
- screenshots of every frame in this flow;
- exported vectors for the landing icons, plus the Nigerian flag.

Everything below marked *screenshot-matched* should get a pixel pass once Figma access is restored.

## Screens implemented

| Screen | Figma frame(s) | Source of truth used | Route / component |
|---|---|---|---|
| Landing (desktop) | 7:192 (nav 50:81, hero 7:285, how 7:206, numbers 11:14, footer 20:2421) | Full design spec | `/` `src/app/page.tsx` |
| Landing (mobile) + menu | 158:781, 159:1962 | Screenshot-matched; the menu frame was not opened | `/` (responsive) |
| Guided camera capture (mobile) | 161:479, 165:2135, 165:2270, 165:2683, 193:688 | Screenshot-matched | `/scan` `CameraCapture` |
| Photo upload (desktop + fallback) | 49:2, 59:144 (failed), 59:207 (complete) | Screenshot-matched | `/scan` `UploadCapture` |
| Analysis / loading | 62:364, 196:885, 50:175 | Screenshot-matched | `AnalysisModal` |
| Verify (phone/email + username) | 129:614 card | Screenshot-matched; reworked to PRD §6 | `VerifyModal` |
| OTP / wrong code / verified | 134:734, 137:908, 137:1085 | Screenshot-matched | `VerifyModal` |
| Verification result | 177:1402 (positive), 177:2748 (negative) | Screenshot-matched; reworked to PRD §32–§36 | `/result/[id]` |

## Deliberate changes required by the PRD (visual treatment kept)

| Figma | Implemented | PRD |
|---|---|---|
| "How many sides does your product have?" sheet; Front/Left/Back/Right view chips and tiles | No side question. The same chips/tiles show evidence progress: Product identity, Packaging, Barcode, Manufacturer, (Batch/expiry) | §7, §8 |
| "My product only has 2 sides" checkbox | Removed | §7 |
| "Matching NAFDAC records…" loading step; "NAFDAC data" / "NAFDAC records" copy | "Checking known counterfeit patterns…"; NAFDAC mentions removed | §24 |
| "Create free account to see result", Name/Email/Password, Google, "Already have an account? Login" | "Verify to see your result", Phone \| Email toggle, contact + Username, no password, no Google, no separate login | §6 |
| "Email verified! → Reveal result" tap | Shown briefly, then the result opens automatically (button still works) | §6 "immediately reveal" |
| "98% / 50% Originality score" circle | Same circle shows the verdict (Strong Match, Major Mismatch…), with confidence on a separate line, never as a percentage | §32, §33 |
| "Scores of 85% and above…" | Plain explanation of the verdict and what confidence means | §33 |
| "Brand packaging update / New design" | Shown only when the engine actually resolved a packaging-version conflict | §16, §30 |
| Download result, Share, Leave comment | Not built: not in the PRD | — |
| Step copy "Capture all sides…", "…authentic or potentially fake." | Adaptive capture copy; evidence-based result copy | §7, §59 |

## Known gaps (fix in the Figma pass)

- **Missing assets** (blocked by the Figma limit; not substituted):
  - "ORIGINAL" stamp `24:748` (its slot is reserved in the hero);
  - numbers-card decorations `30:36` (circles) and `30:45` (triangles);
  - testimonial photos `116:168/172/176`.
- **Hand-drawn icons**: small UI icons (gallery, scan, flash, close, check, trash, thumbs, back) are drawn in the same line style, not exported from Figma.
- **Desktop result layout** (2026-11-22): rebuilt from exports of frames 62:566 (original) and 82:444 (fake) supplied by the product owner (the MCP limit still blocks direct reads). Matched: 250px photo card + content column with 64px gap, 180px verdict circle with icon, serif headings, summary card, ghost + filled action row, meta and disclaimer. Deliberate differences: 82:444's "Originality score 50%" replaced by the PRD verdict + evidence confidence (no percentages); NAFDAC copy removed (PRD §24); Share, Download result and Leave comment omitted (not in MVP), their slot holds Report this product + Verify another product.
- **Testimonials**: the "How we are keeping Nigerians safe" section is held back pending a product decision (see decisions.md #12).
- **Review / Unable verdict colours**: Figma only defines green (positive) and red (negative). Review Recommended uses a new amber (`--amber`) and Unable to Verify uses neutral grey (decisions.md #13).
- **Copy typo**: "across Nigeria in by NAFDAC & SON" was corrected to "across Nigeria by NAFDAC & SON".

## Upload / verification UX pass (2026-11-22)
- Large evidence tiles (Product identity / Packaging / Barcode / Manufacturer) replaced by a compact read-only "AI checks" line.
- Single dropzone replaced by a views grid (every photo visible, replace/remove), a "Needed next" slot and a guidance row with the secondary filled button (the "Try it for free" treatment).
- Loading modal (62:364) extended into a live stage checklist; the percentage bar was removed.

## Final frontend refinement (2026-11-22)
- Upload: no "AI checks" label (checkpoints kept); empty state = subheading "Start with the front" + upload CTA (body copy removed); one upload icon for every add-a-photo action (CTA, needed-next slot, Replace, Retake); ready state = full-width Verify now only (no success banner); views sit in one contained row that scrolls sideways so the CTA stays above the fold at 1280×800 and 1440×900; Remove is icon-only in the compact cards.
- Result: the 180px verdict circle from 62:566 is replaced by a "result at a glance" hero (status icon · verdict headline · separate confidence chip · one-sentence reason), per the product owner's reference. Strong Match uses a soft tint/outlined icon; Verified by Manufacturer a stronger fill/solid icon. The confidence explanation moved below the summary. Mobile order: hero → photos → product → summary → actions.
- My scans: two-column card grid (desktop/tablet), one column at phone widths; shared verdict/confidence chips (components/Status.tsx); "Verify another product" is a header CTA; Sign out moved to the site navigation (desktop links + mobile menu).

## Dedicated mobile scanner (2026-11-22)
Reference: the product owner's "mobile scanning flow" board (Figma 158:1841 family). Kept: full-height camera, white corner guides, flash top-left, close top-right, gallery bottom-left, purple "Tap to scan", scanning sweep, "Product scanned ✓", Verify now above the view chips, chips with completed (purple, ✓) and current (dark outline) states. Deliberate differences:
- No fixed Front → Left → Back → Right and no package-side chips: the bottom row shows the SAME evidence checkpoints as desktop (`AiChecks` over server `progress.items`), with the checkpoint(s) the current step collects (`progress.next.targets`) emphasised. Guidance flows as one continuous session ("Now show the back of the box", "Move closer to the barcode", "Great — almost done", "Evidence captured").
- Hands-free capture (2026-11-24): one "Start scan" tap, then an on-device loop (`src/lib/scan/autocapture.ts`) captures a frame only when the product is in the guide, readable, steady and a view not already captured; each candidate goes to the server once. "Front captured ✓" shows ~1 s, then the server's next instruction. A small shutter is the manual fallback; Tap to scan per photo is gone.
- The one primary instruction is a compact glass pill inside the camera, directly above the centre control (Start scan, then the manual shutter; same `.glass` treatment as the gallery and flash controls; quality feedback and "All required details captured ✓" use the same pill), derived from shared server progress (`NextView.short`, "Now …" / "Almost done — …"), wrapping to two lines rather than truncating. Checkpoints use the plain desktop look (check / grey ring + text), the current one only gets a purple ring. There is no Verify now on the mobile scanner: once the shared eligibility over server progress is "complete", "All required details captured" shows briefly and verification starts automatically (once; the server gate re-checks). The mobile menu reuses the desktop link tokens (one group), separates Sign out, marks the active route with a purple dot, and uses the desktop CTA (`--purple` on `--purple-50`). Poor photos show "Too blurry · Hold your phone steady…" and the retake replaces the poor photo.
- Photos are managed from a small "Your photos" button (bottom-right, last photo + count) that opens a compact list with Retake / Remove, instead of a single trash icon.
- Loader: the shared live-stage checklist; the reference's "23%" bar is not used.

## Product not found + retry (2026-11-22, attached designs)
- Product not found form (mobile + desktop):
  - centred column of about 600px on desktop;
  - serif card title, pill inputs, lavender "Click to upload" with file rows (name and red trash icon) above it;
  - email helper text; purple Submit with an arrow.
  - Addition: a one-line "This does not mean it is fake" note (PRD wording requirement). Nothing else is added below the card.
- Thank you: serif title, copy, and a "Verify another product" CTA; a purple-gradient "Spot the original" card with a target icon and a white "Play now →" button.
- Retry: a bottom sheet with a handle, serif title, bullets and a lavender CTA. The mobile CTA is labelled "Retry scan" (live camera); desktop and the gallery use "Retry image". An optional "Upload from gallery instead" link was added.

## Spot the Original (2026-11-22, attached desktop + mobile designs)
- Desktop:
  - centred 800px column; stats row (points | rank + Leaderboard › | streak) above the serif heading;
  - two cards side by side with a top-right square check; full-width "Am I right? →";
  - correct: product card on the left, "+10 points earned!" and metrics on the right, then Next round;
  - incorrect: Fake (red) / Original (purple) labels, a grey Key differences card, then Try again (pale) and Next round (purple);
  - leaderboard as a right-hand panel; streak as a centred card with pale decorative circles.
- Mobile: products stacked with 20px gutters; full-width buttons with Next round above Try again; leaderboard and streak as bottom sheets with a handle; the stats row scrolls sideways when it doesn't fit, as cropped in the design.
- Known differences:
  - Product photos are the repository fixtures (photos of printed labels on a table), not the Hollandia renders in the mockup.
  - The music button shows the muted icon until the first interaction, because browsers block autoplay. After that it shows the playing icon.
  - The mobile sheets show no visible close button, matching the design; tapping outside or pressing Escape closes them, and the close button appears on keyboard focus.
- Refinements (2026-11-22):
  - Desktop: the first round (nav, stats, heading, both cards and "Am I right?") fits one viewport down to 1280×720. Card height follows the viewport and keeps the design ratio.
  - Mobile: "Am I right?" floats at the bottom, inside the gutters and above the safe area.
  - Dialogs fade and slide in, and reverse on close. Their header stays fixed while the body scrolls.
  - The nav is now a near-solid surface (alpha 0.97, was 0.6).
