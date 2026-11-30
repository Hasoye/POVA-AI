/**
 * Catalogue matching: which supported product VARIANT do the photos show? Pure and deterministic (unit tested); the
 * server loads the catalogue rows and the AI's observations, this ranks them and explains why.
 *
 * Principles:
 *  • Reasonable naming variations are tolerated (case, punctuation, word order, "&"/"and", the brand or size repeated
 *    inside the printed name, a registered alias) — exact text is not required.
 *  • Size is compared as a quantity (1 L = 1000 ml; 0.5 kg = 500 g), never as a string.
 *  • Material variant differences stay decisive: a different size, flavour/formulation or brand REJECTS a candidate.
 *    Brand or manufacturer alone never selects one.
 *  • When more than one variant remains plausible (e.g. the flavour isn't readable and two flavours share a size),
 *    the result is ambiguous — never an unsupported pick.
 *  • A barcode is not required here; barcode identification is handled separately and wins when present.
 *  • Identification says nothing about authenticity.
 *
 * Diagnostics are internal (server logs / verification audit). They name catalogue rows by id and say which rule
 * decided; they are never shown to the person scanning.
 */

export interface CatalogueVariant {
  variantId: string;
  brand: string;
  productName: string;
  /** Variant name (flavour / formulation); "Standard" = the product has no named variants. */
  variantName: string;
  netContent: string;
  manufacturer: string | null;
  isSupported: boolean;
  /** Extra names staff registered (expected feature "name_alias"). */
  aliases?: string[];
}

export interface Observed {
  brand?: string | null;
  productName?: string | null;
  netContent?: string | null;
  /** Flavour / formulation / variant as printed. */
  variant?: string | null;
  manufacturer?: string | null;
}

export type CandidateDecision = "selected" | "plausible" | "rejected";
export interface CandidateDiagnostic { variantId: string; decision: CandidateDecision; score: number; reasons: string[] }
export interface MatchResult {
  status: "matched" | "ambiguous" | "no_match" | "insufficient";
  variantId: string | null;
  /** All supported-or-not plausible candidates, best first (ambiguous: two or more). */
  plausible: string[];
  diagnostics: CandidateDiagnostic[];
}

// ---------------------------------------------------------------- text

const STOP = new Set(["the", "a", "an", "of", "with", "for", "new", "improved"]);
/** Lowercase words without punctuation; "&" → "and"; accents folded. */
export function words(s: string | null | undefined): string[] {
  return (s ?? "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w));
}
const norm = (s: string | null | undefined) => words(s).join(" ");

/** Symmetric word overlap (Dice) on word sets; 1 = same words in any order. */
export function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const A = new Set(a), B = new Set(b);
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return (2 * both) / (A.size + B.size);
}
/** How much of `inner` is contained in `outer` (0–1). */
function containment(inner: string[], outer: string[]): number {
  if (!inner.length) return 0;
  const O = new Set(outer);
  return inner.filter((w) => O.has(w)).length / inner.length;
}

// ---------------------------------------------------------------- quantities

const UNIT: Record<string, { base: "ml" | "g" | "count"; factor: number }> = {
  ml: { base: "ml", factor: 1 }, millilitre: { base: "ml", factor: 1 }, milliliter: { base: "ml", factor: 1 }, cl: { base: "ml", factor: 10 }, dl: { base: "ml", factor: 100 },
  l: { base: "ml", factor: 1000 }, ltr: { base: "ml", factor: 1000 }, litre: { base: "ml", factor: 1000 }, liter: { base: "ml", factor: 1000 }, lt: { base: "ml", factor: 1000 },
  g: { base: "g", factor: 1 }, gm: { base: "g", factor: 1 }, gms: { base: "g", factor: 1 }, gram: { base: "g", factor: 1 }, grams: { base: "g", factor: 1 }, mg: { base: "g", factor: 0.001 },
  kg: { base: "g", factor: 1000 }, kilo: { base: "g", factor: 1000 }, oz: { base: "g", factor: 28.3495 }, lb: { base: "g", factor: 453.592 },
  tablets: { base: "count", factor: 1 }, tablet: { base: "count", factor: 1 }, tabs: { base: "count", factor: 1 }, capsules: { base: "count", factor: 1 }, caplets: { base: "count", factor: 1 },
  sachets: { base: "count", factor: 1 }, pcs: { base: "count", factor: 1 }, pieces: { base: "count", factor: 1 }, pack: { base: "count", factor: 1 }
};
export interface Quantity { base: "ml" | "g" | "count"; amount: number }
/** "500 ml", "0.5L", "1 Ltr", "20 tablets", "1,5 kg" → a comparable quantity (null if none can be read). */
export function quantity(s: string | null | undefined): Quantity | null {
  const m = (s ?? "").toLowerCase().replace(/(\d),(\d)/g, "$1.$2").match(/(\d+(?:\.\d+)?)\s*(?:x\s*\d+\s*)?([a-z]+)/);
  if (!m) return null;
  const u = UNIT[m[2] ?? ""];
  const n = Number(m[1]);
  return u && Number.isFinite(n) && n > 0 ? { base: u.base, amount: n * u.factor } : null;
}
/** Same quantity within print tolerance (1 %); null when either side can't be read. */
export function sameQuantity(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const qa = quantity(a), qb = quantity(b);
  if (!qa || !qb) return null;
  if (qa.base !== qb.base) return false;
  return Math.abs(qa.amount - qb.amount) <= Math.max(qa.amount, qb.amount) * 0.01;
}
/** Words of a printed name without its quantity ("Yoghurt Drink 500 ml" → yoghurt drink). */
const withoutQuantity = (s: string | null | undefined) => words((s ?? "").replace(/\d+(?:[.,]\d+)?\s*(?:x\s*\d+\s*)?[a-z]+\b/gi, " "));

// ---------------------------------------------------------------- matching

const NAME_MIN = 0.8; // the product name's words must essentially be there (any order, brand/size words ignored)
const BRAND_MIN = 0.8;

export function matchCatalogue(observed: Observed, catalogue: CatalogueVariant[]): MatchResult {
  const ob = words(observed.brand);
  const oName = withoutQuantity(observed.productName);
  if (!ob.length && !oName.length) return { status: "insufficient", variantId: null, plausible: [], diagnostics: [] };
  const diagnostics: CandidateDiagnostic[] = [];
  for (const c of catalogue) {
    const reasons: string[] = [];
    let score = 0;
    let rejected = false;
    const reject = (why: string) => { rejected = true; reasons.push(why); };
    const cb = words(c.brand);
    // Brand: printed brand, or the brand words appearing in the printed name.
    const brandSim = ob.length ? Math.max(similarity(ob, cb), containment(cb, ob)) : containment(cb, oName);
    if (brandSim >= BRAND_MIN) { score += 2; reasons.push("brand matches"); }
    else if (ob.length) reject(`brand differs ("${norm(observed.brand)}" vs "${norm(c.brand)}")`);
    else reject("brand not seen");
    // Product name: the registered name's words inside the printed name (brand and size words removed), or an alias.
    const printed = oName.filter((w) => !cb.includes(w));
    const nameWords = withoutQuantity(c.productName).filter((w) => !cb.includes(w));
    const nameSim = Math.max(
      Math.min(containment(nameWords, printed), Math.max(similarity(nameWords, printed), containment(printed, nameWords))),
      ...(c.aliases ?? []).map((a) => similarity(withoutQuantity(a).filter((w) => !cb.includes(w)), printed))
    );
    const variantWords = words(c.variantName === "Standard" ? "" : c.variantName);
    if (!printed.length) reject("product name not readable");
    else if (nameSim >= NAME_MIN) { score += 3; reasons.push(nameSim === 1 ? "name matches" : `name matches (${Math.round(nameSim * 100)}%)`); }
    else {
      // The printed name may carry the variant words too ("Custard Powder Vanilla"): allow name + variant together.
      const combined = similarity([...nameWords, ...variantWords], printed);
      if (combined >= NAME_MIN) { score += 3; reasons.push("name matches with variant words"); }
      else reject(`name differs (${Math.round(nameSim * 100)}%)`);
    }
    // Size: decisive when both are readable.
    const same = sameQuantity(observed.netContent ?? observed.productName, c.netContent);
    if (same === true) { score += 3; reasons.push("size matches"); }
    else if (same === false) reject(`size differs (${observed.netContent ?? "?"} vs ${c.netContent})`);
    else reasons.push("size not readable");
    // Variant (flavour / formulation): decisive when the catalogue row names one and the pack shows a different one.
    if (variantWords.length) {
      const seen = [...words(observed.variant), ...oName];
      const v = containment(variantWords, seen);
      if (v >= 0.99) { score += 2; reasons.push("variant matches"); }
      else if (words(observed.variant).length && similarity(variantWords, words(observed.variant)) < 0.5) reject(`variant differs ("${norm(observed.variant)}" vs "${norm(c.variantName)}")`);
      else reasons.push("variant not confirmed");
    } else if (words(observed.variant).length) {
      reasons.push("pack shows a variant the catalogue row doesn't name");
    }
    // Manufacturer: supporting only; a clearly different one rejects (never selects on its own).
    if (observed.manufacturer && c.manufacturer) {
      const m = Math.max(similarity(words(observed.manufacturer), words(c.manufacturer)), containment(words(c.manufacturer), words(observed.manufacturer)));
      if (m >= 0.6) { score += 1; reasons.push("manufacturer matches"); }
      else if (m < 0.2) reject("manufacturer differs");
    }
    if (!c.isSupported) reasons.push("not enabled for scanning");
    diagnostics.push({ variantId: c.variantId, decision: rejected ? "rejected" : "plausible", score: rejected ? 0 : score, reasons });
  }
  const plausible = diagnostics.filter((d) => d.decision === "plausible").sort((a, b) => b.score - a.score);
  // Several plausible variants: keep only the ones whose size AND variant were positively confirmed, if that settles it.
  const confirmed = plausible.filter((d) => d.reasons.includes("size matches") && !d.reasons.includes("variant not confirmed"));
  const pool = confirmed.length ? confirmed : plausible;
  const winner = pool.length === 1 ? (pool[0] ?? null) : null;
  if (winner) winner.decision = "selected";
  return {
    status: winner ? "matched" : pool.length > 1 ? "ambiguous" : "no_match",
    variantId: winner?.variantId ?? null,
    plausible: pool.map((d) => d.variantId),
    diagnostics
  };
}
