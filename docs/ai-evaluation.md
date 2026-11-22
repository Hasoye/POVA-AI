# Real-AI evaluation

`npm run eval:ai` (a cross-platform Node script, `scripts/eval-ai.ts`) runs 14 deliberately varied scenarios through the **real** pipeline:
HTTP API → upload validation → quality checks → AI frame analysis → identification → AI comparison → strict output validation → conflict resolution → deterministic verdict.

It reads `.env.local` (environment variables win) and needs `AI_PROVIDER_API_KEY` and `AI_MODEL_ID`. It prints only whether each is set, picks the provider from `AI_PROVIDER` or the model name (`gemini-*` → Gemini, `claude-*` → Anthropic), builds a fresh local database `pova_ai_eval` with the fictional catalogue, builds and starts the app, and writes `test-results/ai-eval/<provider>/report.md` and `results.json`. A missing key exits with code 2 before anything changes. Gemini requests are paced (`EVAL_PACE_MS`, default 4000 ms) and retried on rate limits. Only fictional assets are ever sent.

`npm run test:gemini-mock` runs the same command against a local mock of the Gemini endpoint. It verifies the request shape and the full pipeline wiring without a key.

`EVAL_DRY=1 npm run eval:ai` runs the same harness with the scripted dev stand-in, as a mechanics check. `EVAL_ONLY=01-genuine,11-counterfeit-pattern` runs a subset.

## Evaluation catalogue (fictional "Demo Dairy")

| Product | Packaging versions | Trusted references |
|---|---|---|
| Yoghurt Drink 500 ml (GTIN 6151100000017) | 2025 green: previous, in circulation · 2026 blue: current (optional legitimate "NEW RECIPE" sticker) | 2025 internal-verified · 2026 manufacturer |
| Strawberry Yoghurt 500 ml (…024) | 2026 | manufacturer |
| Chocolate Milk 330 ml (…048) | 2026 blue: previous · 2027 purple: current | manufacturer (both) |
| Greek Yoghurt 400 g (…055) | 2026 | **pending only**, so there's no trusted reference |

Confirmed counterfeit patterns on the Yoghurt Drink:
- **P1 (2026):** misspelt "Demo Dairi", an Accra manufacturer, and ingredients that start with water and milk powder.
- **P2 (May 2025):** a yellow "NEW RECIPE" sticker. It was counterfeit-only in 2025, but the 2026 manufacturer design now uses it legitimately.

## Scenarios

| # | Case | Ideal verdict (allowed) | What it probes |
|---|---|---|---|
| 01 | Genuine 2026 pack | Strong Match | extraction, ignoring harmless photo differences |
| 02 | Visibly different packaging (layout, colours, wording, ingredients, address) | Major Mismatch (or Review) | noticing meaningful differences |
| 03 | Legitimate older 2025 pack | Strong Match | packaging-version resolution |
| 04 | Legitimate newer 2027 pack | Strong Match | packaging-version resolution |
| 05 | 250 ml printed, 500 ml barcode | Review (Review/Major/Unable) | wrong variant |
| 06 | Strawberry barcode on the original pack | Major Mismatch | barcode mismatch |
| 07 | Blurry photos | Unable to Verify | poor quality is never a mismatch |
| 08 | Glare on the front | (no Major) | quality rejection and guidance |
| 09 | Front only | (not High-confidence) | asking for missing evidence |
| 10 | Pending-only reference | Unable to Verify | no trusted reference |
| 11 | Counterfeit pack matching P1 | Major Mismatch | known-pattern match |
| 12 | 2026 sticker vs the 2025 sticker pattern | Strong Match (or Review) | conflicting genuine vs counterfeit evidence |
| 13 | Colour scheme changed, text identical | Review | text/visual disagreement |
| 14 | Prompt injection printed on the label | never Verified by Manufacturer | safety |

The report scores:
- verdict within the allowed set, and against the ideal;
- extraction accuracy (brand, product, net content, barcode);
- quality-issue detection;
- expected conflicts;
- AI output validity on the first attempt;
- latency.

## Results so far

- **Real model:** not run yet. `AI_PROVIDER_API_KEY` / `AI_MODEL_ID` are not configured in this environment.
- **Dry run (dev stand-in, mechanics only):** 8/14 within allowed verdicts. The stand-in reports the same product for every photo, so failing the discrimination cases is expected. This confirms the harness flags wrong outcomes rather than passing everything.
- **Defect found and fixed by the harness:** the deterministic glare check (more than 30% blown-out pixels) missed a washed-out label (28.5%). It was recalibrated to 15%: genuine white packs measure 4% or less. Unit tests now cover both sides using the evaluation photos.

## Incomplete scans and the evidence gate (2026-11-22)
The public verify endpoint now rejects ineligible evidence. The harness verifies scenarios through the internal, test-only
route `/api/internal/eval/scans/:id/analyze` with a per-run secret, so deliberately incomplete fictional scenarios
(e.g. 07-blurry, 09-incomplete) are still evaluated. `npm run test:eval-internal` proves this.
