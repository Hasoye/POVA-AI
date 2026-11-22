# External references & APIs

PRD §22–§24. External sources help answer "what product is this supposed to be?" — they never prove a physical item is genuine.

| Source | Use | Status | Notes |
|---|---|---|---|
| Supabase (Auth, Postgres, Storage) | Platform | In use | Separate projects for dev / test / prod |
| Vision LLM provider (Anthropic Messages API) | Frame check, comparison | Adapter built and unit-tested against a mocked network; **not yet run with a real key** | Server-side only. A forced tool call whose JSON schema is generated from the zod schemas, then strict validation again; temperature 0; images ≤1568px; scan images plus trusted reference images; the model ID is stored per run |
| Google Gemini API (`generateContent`) | Development/evaluation vision provider | Adapter built (`src/lib/server/ai-gemini.ts`); unit-tested with a mocked network and end-to-end against a local mock; real runs happen on the owner's machine via `npm run eval:ai` | `x-goog-api-key` header; images as `inline_data`; `responseMimeType: application/json` + `responseJsonSchema` converted from the zod schemas (no `anyOf`/`const`); strict re-validation; retries 429/500/503 using `retryDelay`; **refused in production** (free tier) and used only with fictional assets |
| SMS provider (via Supabase Auth) | Phone OTP | To configure | Choose a provider with reliable Nigerian delivery; configured in Supabase, not in app code |
| SMTP (via Supabase Auth) | Email OTP | To configure | |
| GS1 / GTIN data | Barcode → product identity | Not integrated | Only with authorised access (e.g. GS1 Nigeria / Verified by GS1 licence) |
| Open product databases (e.g. Open Food Facts) | Identity enrichment | Not integrated | Check licence (ODbL attribution/share-alike) before use; tier 6 at most |
| Manufacturer verification services | Verified by Manufacturer | Interface only | `ManufacturerVerification` adapter per manufacturer; requires a partnership |
| Official brand sites | Reference discovery | Manual | Admin records provenance; tier 4 after review |
| Social media | Intelligence discovery only | Manual | Never ground truth; tracked in `public_intelligence_sources` with repost links |
| **NAFDAC** | — | **Not built** | No scraping, no private endpoints, no claims of automated checks. Add as an adapter only with authorised access (PRD §24) |

## Adapter contract

Every provider adapter must: time out, return a typed failure (`lookup_failed`, `provider_error`) rather than throw, never block a verdict path (the engine treats failures as "not checked"), and be rate-limited per user.
