import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { parseAiOutput } from "@/lib/verification/ai-output";
import { emptyExtraction } from "@/lib/references/extraction";
import type { AiProvider } from "./ai";
import { classifyHttp, type AiFailure } from "./ai-errors";
import { serverEnv } from "./env";

/**
 * DEVELOPMENT / TEST STAND-IN for the AI provider (AI_PROVIDER=dev). Deterministic, offline, fictional.
 * Never reachable in production: env validation refuses AI_PROVIDER=dev when APP_ENV=production, and this
 * factory throws for production as well. Kept out of ai.ts so real providers and test fixtures don't mix.
 *
 * Like a real vision model, it decides WHICH SURFACE a photo shows from the photo alone. The capture request is
 * ignored on purpose: a second photo of the front taken after "Show the back" is still the front (this stand-in
 * once answered from the request, which hid exactly that failure from the tests).
 *
 * How it "sees":
 *  1. Known fictional fixture photos (tests/e2e/fixtures) are recognised by appearance — nearest neighbour on a
 *     blurred layout thumbnail + lighting-independent colour, against each fixture and tilted/zoomed variants of it.
 *     Close and unambiguous → that surface (high/medium confidence). Ambiguous → low confidence ("uncertain"), never
 *     a guess. So a tilted or dimmed front stays the front or becomes uncertain; it never turns into the back.
 *  2. Solid-colour test photos (tests/e2e/helpers.ts solidPng) drive specific evidence paths, independent of the
 *     request: red = unlisted jar (front) · magenta = pouch front · cyan = fictional medicine front ·
 *     yellow = back with an unreadable barcode and a conflicting size · green = back with another product's
 *     barcode · blue = back with an unreadable barcode · orange = pouch back with no barcode printed on it ·
 *     olive = pouch back whose barcode is visible but too small · teal = that back closer, barcode legible ·
 *     plum = glossy pouch FRONT with local glare (brand + name legible, net content not, glare over the barcode
 *     area) · pale grey = a photo washed out by glare where only the pack shape is visible (nothing legible).
 *     Phase 35: near-white pixels (reflections) are left out of the colour reading, so a solid test colour with a
 *     white "reflection" patch still drives its path; no existing test colour contains near-white pixels.
 *  3. Anything else: an uncertain view with nothing legible (it never invents a surface or evidence).
 */
const DEV_BARCODE = "6151100000017"; // matches supabase/seed/dev_seed.sql
type Frame = NonNullable<Awaited<ReturnType<AiProvider["analyzeFrame"]>>>;
type Observed = NonNullable<Frame["observed"]>;
type FrameCore = Omit<Frame, "unclear" | "absent" | "extras" | "suggestion" | "observed"> & Partial<Pick<Frame, "unclear" | "absent" | "extras" | "suggestion">>
  & { observed: (Omit<Observed, "variant"> & { variant?: string | null }) | null };
/** The inspection extras default to "nothing unclear, nothing known absent, no suggestion" (as a model would). */
const F = (x: FrameCore): Frame => ({ unclear: [], absent: [], extras: [], suggestion: { action: "none", target: "any" }, ...x, observed: x.observed ? { variant: null, ...x.observed } : null });
type Kind = "carton_front" | "carton_back" | "unlisted_front" | "unlisted_back";

const DAIRY = { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" };
const KIND_SURFACE: Record<Kind, "front" | "back"> = { carton_front: "front", carton_back: "back", unlisted_front: "front", unlisted_back: "back" };
const FIXTURES: [string, Kind][] = [
  ["product.jpg", "carton_front"], ["real/genuine-front.jpg", "carton_front"], ["real/reference-front.jpg", "carton_front"],
  ["real/genuine-back.jpg", "carton_back"], ["real/reference-back.jpg", "carton_back"],
  ["unknown-product.jpg", "unlisted_front"], ["unknown-product-back.jpg", "unlisted_back"]
];

function frameFor(kind: Kind, confidence: "high" | "medium"): Frame {
  return F(frameCore(kind, confidence));
}
function frameCore(kind: Kind, confidence: "high" | "medium"): FrameCore {
  const surfaces = [{ surface: KIND_SURFACE[kind], confidence, visibility: "full" as const }];
  switch (kind) {
    case "carton_front":
      return { issues: [], found: ["product_identity", "packaging"], packagingType: "box_carton", packagingConfidence: "high", surfaces, barcode: null, observed: { ...DAIRY, manufacturer: null } };
    case "carton_back":
      return { issues: [], found: ["barcode", "manufacturer", "batch_expiry"], packagingType: "box_carton", packagingConfidence: "high", surfaces, barcode: DEV_BARCODE,
        observed: { ...DAIRY, manufacturer: "Demo Dairy Ltd" } };
    case "unlisted_front":
      return { issues: [], found: ["product_identity", "packaging"], packagingType: "jar", packagingConfidence: "high", surfaces, barcode: null,
        observed: { brand: "Unlisted Brand", productName: "Mystery Cream", netContent: "50 ml", manufacturer: null } };
    case "unlisted_back":
      return { issues: [], found: ["barcode", "manufacturer", "batch_expiry"], packagingType: "jar", packagingConfidence: "high", surfaces, barcode: null,
        observed: { brand: "Unlisted Brand", productName: null, netContent: "50 ml", manufacturer: "Mystery Labs Ltd" } };
  }
}

const UNCERTAIN: Frame = F({ issues: [], found: [], packagingType: "other_unknown", packagingConfidence: "low", surfaces: [{ surface: "other", confidence: "low", visibility: "partial" }], barcode: null, observed: null });

// ---- appearance matching (dev only)
interface Feat { z: number[]; rgb: number[] }
async function feat(input: Buffer): Promise<Feat> {
  const { data } = await sharp(input).rotate().resize(24, 32, { fit: "fill" }).blur(1).greyscale().raw().toBuffer({ resolveWithObject: true });
  const v = Array.from(data);
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
  const { channels } = await sharp(input).stats();
  const t = channels.slice(0, 3).reduce((a, c) => a + c.mean, 0) || 1;
  return { z: v.map((x) => (x - m) / sd), rgb: channels.slice(0, 3).map((c) => (3 * c.mean) / t) };
}
function distance(a: Feat, b: Feat): number {
  let c = 0;
  for (let i = 0; i < a.z.length; i++) c += (a.z[i] ?? 0) * (b.z[i] ?? 0);
  return (1 - c / a.z.length) / 2 + Math.hypot(...a.rgb.map((x, i) => x - (b.rgb[i] ?? 0)));
}
/** A fixture plus tilted / zoomed variants of it (on its own background and on neutral greys). */
async function variants(file: string): Promise<Buffer[]> {
  const base = await sharp(file).rotate().resize(150, 200, { fit: "cover" }).png().toBuffer(); // small: features are 24×32
  const px = await sharp(base).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
  const out = [base, await sharp(base).resize(180, 240).extract({ left: 15, top: 20, width: 150, height: 200 }).png().toBuffer()];
  for (const background of [{ r: px[0] ?? 128, g: px[1] ?? 128, b: px[2] ?? 128 }, { r: 128, g: 128, b: 128 }, { r: 210, g: 210, b: 210 }])
    for (const angle of [-14, -7, 7, 14]) out.push(await sharp(base).rotate(angle, { background }).resize(150, 200, { fit: "cover" }).png().toBuffer());
  return out;
}
let registry: Promise<{ kind: Kind; f: Feat }[]> | null = null;
function fixtureRegistry() {
  registry ??= (async () => {
    const dir = path.join(process.cwd(), "tests", "e2e", "fixtures");
    const out: { kind: Kind; f: Feat }[] = [];
    for (const [file, kind] of FIXTURES) {
      const p = path.join(dir, file);
      if (!existsSync(p)) continue; // no fixtures (e.g. a deployed dev build): colour hooks / uncertain only
      for (const v of await variants(p)) out.push({ kind, f: await feat(v) });
    }
    return out;
  })();
  return registry;
}
/** Nearest fixture SURFACE, only when close and clearly better than any other surface; otherwise "uncertain". */
export async function recogniseFixture(jpeg: Buffer): Promise<{ kind: Kind; confidence: "high" | "medium" } | "uncertain" | null> {
  const reg = await fixtureRegistry();
  if (!reg.length) return null;
  const f = await feat(jpeg);
  const best = new Map<Kind, number>();
  for (const r of reg) best.set(r.kind, Math.min(best.get(r.kind) ?? Infinity, distance(f, r.f)));
  const ranked = [...best.entries()].sort((a, b) => a[1] - b[1]);
  const [first] = ranked;
  if (!first || first[1] >= 0.3) return null; // not one of the fixtures
  const rival = ranked.find(([k]) => k !== first[0]); // any other product or other surface
  if (rival && rival[1] - first[1] < 0.1) return "uncertain";
  return { kind: first[0], confidence: first[1] < 0.12 ? "high" : "medium" };
}

/**
 * Test hook (development/test only — the stand-in never runs in production): DEV_AI_FAIL=404|401|403|429|503 makes
 * every call fail like that provider status, so the protection paths can be exercised end to end without a provider.
 */
function simulatedFailure(): AiFailure | null {
  let code = NaN;
  try { code = Number(serverEnv().DEV_AI_FAIL ?? ""); } catch { /* no server env (unit tests): never simulate */ }
  return Number.isInteger(code) && code >= 400 ? classifyHttp(code) : null;
}

export function createDevStandinProvider(appEnv: "development" | "test" | "production"): AiProvider {
  // Defence in depth: env validation already refuses AI_PROVIDER=dev when APP_ENV=production.
  if (appEnv === "production") throw new Error("The development AI stand-in is never available in production");
  return {
    modelVersion: () => "dev-standin-2",
    // No model metadata to check. Used as the scanner's start-of-scan hook: the appearance registry (~2–3 s of image
    // work the first time) is built in the background while the camera opens, instead of on the first photo.
    async preflight() {
      void fixtureRegistry().catch(() => undefined);
      return { status: "not_applicable", diag: "AI-OK" };
    },
    // The capture request (second argument) is deliberately not used: the photo alone decides.
    // No network: each call is ONE simulated attempt through the usage guard, so budgets, single-flight and the
    // circuit breaker behave exactly as with a real provider in tests (DEV_AI_FAIL simulates provider failures).
    async analyzeFrame(b64, _hint, hooks) {
      const refused = await hooks?.before(false);
      if (refused) return null;
      const simulated = simulatedFailure();
      hooks?.after({ ok: !simulated, failure: simulated ?? undefined, ms: 0, retry: false, sent: true });
      if (simulated) return null;
      const bytes = Buffer.from(b64, "base64");
      const known = await recogniseFixture(bytes);
      if (known === "uncertain") return UNCERTAIN;
      if (known) return frameFor(known.kind, known.confidence);
      // Mean colour of the non-reflection pixels (near-white = reflection, ignored; all-white keeps the plain mean).
      const { data: px, info } = await sharp(bytes).removeAlpha().resize(200, 200, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
      let n = 0, rs = 0, gs = 0, bs = 0, ra = 0, ga = 0, ba = 0;
      for (let i = 0; i + 2 < px.length; i += info.channels) {
        const r = px[i] ?? 0, g = px[i + 1] ?? 0, b = px[i + 2] ?? 0;
        ra += r; ga += g; ba += b;
        if (r >= 245 && g >= 245 && b >= 245) continue;
        n++; rs += r; gs += g; bs += b;
      }
      const all = px.length / info.channels || 1;
      const [rc, gc, bc] = n ? [rs / n, gs / n, bs / n] : [ra / all, ga / all, ba / all];
      const front = (packagingType: Frame["packagingType"], observed: FrameCore["observed"]): Frame => F({
        issues: [], found: ["product_identity", "packaging"], packagingType, packagingConfidence: "high",
        surfaces: [{ surface: "front", confidence: "high", visibility: "full" }], barcode: null, observed });
      const back = (found: Frame["found"], barcode: string | null, observed: FrameCore["observed"], more: Partial<FrameCore> = {}, packagingType: Frame["packagingType"] = "box_carton"): Frame => F({
        issues: [], found, packagingType, packagingConfidence: "high",
        surfaces: [{ surface: "back", confidence: "high", visibility: "full" }], barcode, observed, ...more });
      // Exact test colours for the autonomous-inspection paths (checked before the broad colour families below).
      const near = (r: number, g: number, b: number) => Math.abs(rc - r) <= 12 && Math.abs(gc - g) <= 12 && Math.abs(bc - b) <= 12;
      // Orange: the pouch's back — manufacturer legible, and no barcode printed on this face (a product without one).
      if (near(230, 130, 30)) return back(["manufacturer"], null, { brand: null, productName: null, netContent: null, manufacturer: "Demo Dairy Ltd" }, { absent: ["barcode"] }, "sachet_pouch");
      // Olive: the pouch's back with a barcode that IS visible but too small to read (→ "Bring the barcode closer").
      if (near(130, 130, 30)) return back(["manufacturer"], null, { brand: null, productName: null, netContent: null, manufacturer: "Demo Dairy Ltd" },
        { unclear: [{ detail: "barcode", reason: "too_small" }], suggestion: { action: "move_closer", target: "barcode" } }, "sachet_pouch");
      // Teal: the same back, closer — the barcode is now legible (recovered after guidance).
      if (near(30, 130, 130)) return back(["barcode", "manufacturer"], DEV_BARCODE, { brand: null, productName: null, netContent: null, manufacturer: "Demo Dairy Ltd" }, {}, "sachet_pouch");
      // Plum: a glossy pouch front with LOCAL glare — brand and name legible; the net content isn't printed legibly
      // here; glare over the barcode area. A camera frame like this is rejected (issues); an upload keeps what is legible.
      if (near(120, 40, 90)) return F({ issues: ["glare"], found: ["product_identity", "packaging"], packagingType: "sachet_pouch", packagingConfidence: "high",
        surfaces: [{ surface: "front", confidence: "high", visibility: "full" }], barcode: null,
        observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: null, manufacturer: null },
        unclear: [{ detail: "barcode", reason: "glare" }], suggestion: { action: "reduce_glare", target: "barcode" } });
      // Pale grey: washed out by glare — the pack is there, nothing on it is legible.
      if (near(205, 205, 210)) return F({ issues: ["glare"], found: ["packaging"], packagingType: "sachet_pouch", packagingConfidence: "low",
        surfaces: [{ surface: "other", confidence: "low", visibility: "partial" }], barcode: null, observed: null,
        unclear: [{ detail: "product_identity", reason: "glare" }], suggestion: { action: "reduce_glare", target: "product_identity" } });
      // Red: a product that is not in the catalogue (front).
      if (rc > gc + 60 && rc > bc + 60) return front("jar", { brand: "Unlisted Brand", productName: "Mystery Cream", netContent: "50 ml", manufacturer: null });
      // Magenta: the yoghurt drink in a flat sachet/pouch (front).
      if (rc > gc + 60 && bc > gc + 60 && Math.abs(rc - bc) < 60) return { ...front("sachet_pouch", { ...DAIRY, manufacturer: null }) };
      // Cyan: a fictional medicine (batch/expiry mandatory), front.
      if (gc > rc + 60 && bc > rc + 60 && Math.abs(gc - bc) < 40) return front("box_carton", { brand: "Demo Relief", productName: "Pain Tablets", netContent: "20 tablets", manufacturer: null });
      // Yellow: a back whose barcode is unreadable and whose size contradicts the front (identity conflict).
      if (rc > bc + 60 && gc > bc + 60 && Math.abs(rc - gc) < 40) return back(["manufacturer"], null, { ...DAIRY, netContent: "1 L", manufacturer: "Demo Dairy Ltd" });
      // Green: a back carrying a barcode registered to a different (fictional) product.
      if (gc > rc + 60 && gc > bc + 60) return back(["barcode", "manufacturer", "batch_expiry"], "6151100000024", { ...DAIRY, manufacturer: "Demo Dairy Ltd" });
      // Blue: a back whose barcode is unreadable (manufacturer legible; no brand/name printed there).
      if (bc > rc + 60 && bc > gc + 60) return back(["manufacturer"], null, null);
      return UNCERTAIN;
    },
    // Reads only what the known fictional fixtures "print" (recognised by appearance); anything else: nothing legible.
    async extractReference(images, hooks) {
      const refused = await hooks?.before(false);
      if (refused) return null;
      const simulated = simulatedFailure();
      hooks?.after({ ok: !simulated, failure: simulated ?? undefined, ms: 0, retry: false, sent: true });
      if (simulated) return null;
      const out = emptyExtraction();
      const read = (value: string, view: string) => ({ value, status: "read" as const, view: view as (typeof out.brand)["view"] });
      // (view is the slot's own name: one of the reference photo views)
      for (const img of images) {
        const known = await recogniseFixture(Buffer.from(img.jpegBase64, "base64"));
        if (!known || known === "uncertain") continue;
        const dairy = known.kind.startsWith("carton");
        const v = img.view;
        if (known.kind === "carton_front" || known.kind === "unlisted_front") {
          out.brand = read(dairy ? DAIRY.brand : "Unlisted Brand", v);
          out.productName = read(dairy ? DAIRY.productName : "Mystery Cream", v);
          out.netContent = read(dairy ? DAIRY.netContent : "50 ml", v);
          out.category = { value: dairy ? "packaged_food" : "cosmetics", status: "read" };
        } else {
          out.manufacturer = read(dairy ? "Demo Dairy Ltd" : "Mystery Labs Ltd", v);
          if (dairy) {
            out.barcodes = [{ digits: DEV_BARCODE, view: v as (typeof out.barcodes)[number]["view"] }];
            out.batchLot = read("DD2611", v);
            out.manufactured = { text: "MFG 08/2026", day: null, month: 8, year: 2026, status: "read", view: v as (typeof out.brand)["view"] };
            out.expiry = { text: "EXP 08/2027", day: null, month: 8, year: 2027, status: "read", view: v as (typeof out.brand)["view"] };
            out.countryOfManufacture = read("Nigeria", v);
          }
        }
      }
      return out;
    },
    async compare(ctx, hooks) {
      const refused = await hooks?.before(false);
      if (refused) return { ok: false, error: refused.code };
      const simulated = simulatedFailure();
      hooks?.after({ ok: !simulated, failure: simulated ?? undefined, ms: 0, retry: false, sent: true });
      if (simulated) return { ok: false, error: `provider_http_${simulated.status ?? 503}` };
      const current = ctx.packagingVersions.find((v) => v.state === "current") ?? ctx.packagingVersions[0];
      const imageIds = ctx.images.map((i) => i.id);
      if (!current) return { ok: false, error: "no_versions" };
      const mismatch = ctx.devScenario === "mismatch";
      return parseAiOutput({
        schemaVersion: "1",
        evidenceQuality: "good",
        groupsCompared: ["identity", "packaging", "text", "production"],
        versionComparisons: [
          {
            packagingVersionId: current.id,
            referenceIds: current.referenceIds,
            match: mismatch ? "partial" : "strong",
            mismatches: mismatch
              ? [
                  { group: "text", field: "manufacturer_address", observed: "Unknown address", expected: "Ikeja, Lagos", aiSeverity: "major", imageIds },
                  { group: "text", field: "ingredients", observed: "Different list", expected: "Milk, sugar, cultures", aiSeverity: "major", imageIds }
                ]
              : []
          }
        ],
        counterfeitMatches: [],
        textAgreement: mismatch ? "weak" : "strong",
        alternativeExplanations: [],
        proposedAssessment: mismatch ? "major_mismatch" : "strong_match",
        confidence: "high",
        recommendedNextCapture: null
      });
    }
  };
}
