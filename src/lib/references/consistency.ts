/**
 * Reference ⇄ product consistency: do these reference photos actually show the product and VARIANT they are being
 * registered for? Deterministic comparison of what the photos show (an AI reading — see extraction.ts) with what the
 * administrator registered. Pure (unit tested); computed again at approval time against the CURRENT product details.
 *
 * Per detail:
 *   consistent — the photos agree with the record
 *   conflict   — the photos clearly show something else (e.g. 1 kg vs 700 g; Vanilla vs Instant Milk)
 *   uncertain  — readable but neither clearly the same nor clearly different
 *   unreadable — visible on the pack but couldn't be read
 *   missing    — not visible in these photos (never a reason to block on its own)
 *
 * A material conflict (identity, brand, size, variant/flavour, barcode, manufacturer) blocks approval until the
 * product details are corrected or the photos replaced. Packaging DESIGN is not compared here: legitimate redesigns
 * and regional versions are separate packaging versions, and a visual difference alone is never a conflict.
 */
import { quantity, sameQuantity, similarity, words } from "@/lib/catalogue/matching";
import type { Suggestions } from "./extraction";

export interface RegisteredProduct {
  brand: string; productName: string; variantName: string; netContent: string; manufacturer: string | null; barcodes: string[];
}
export type ConsistencyState = "consistent" | "conflict" | "uncertain" | "unreadable" | "missing";
export interface ConsistencyItem {
  key: "product" | "brand" | "size" | "variant" | "manufacturer" | "barcode";
  label: string; state: ConsistencyState; material: boolean;
  registered: string | null; observed: string | null; view: string | null; note: string;
}
export interface ConsistencyReport { items: ConsistencyItem[]; blocked: boolean; summary: "consistent" | "conflicts" | "needs_attention" | "nothing_readable" }

const LABEL: Record<ConsistencyItem["key"], string> = { product: "Product name", brand: "Brand", size: "Size", variant: "Variant / flavour", manufacturer: "Manufacturer", barcode: "Barcode" };

export function compareReference(reg: RegisteredProduct, obs: Suggestions): ConsistencyReport {
  const items: ConsistencyItem[] = [];
  const push = (key: ConsistencyItem["key"], state: ConsistencyState, registered: string | null, observed: string | null, view: string | null, note: string, material = true) =>
    items.push({ key, label: LABEL[key], state, material: material && state === "conflict", registered, observed, view, note });
  const unread = (f: { status: string }) => f.status === "unclear";

  // Brand
  const ob = obs.brand.value ?? null;
  if (!ob) push("brand", unread(obs.brand) ? "unreadable" : "missing", reg.brand, null, null, "Brand not readable in these photos.");
  else {
    const s = similarity(words(ob), words(reg.brand));
    push("brand", s >= 0.8 ? "consistent" : s < 0.5 && obs.brand.status === "read" ? "conflict" : "uncertain", reg.brand, ob, obs.brand.view,
      s >= 0.8 ? "Matches." : s < 0.5 ? `The photos show the brand "${ob}".` : "Partly matches — check it.");
  }
  // Product name (brand and size words ignored on both sides; the registered variant words may appear in the printed name)
  const strip = (s: string) => words(s.replace(/\d+(?:[.,]\d+)?\s*[a-z]+\b/gi, " ")).filter((w) => !words(reg.brand).includes(w) && !words(ob ?? "").includes(w));
  const on = obs.productName.value;
  if (!on) push("product", unread(obs.productName) ? "unreadable" : "missing", reg.productName, null, null, "Product name not readable in these photos.");
  else {
    const printed = strip(on);
    const name = strip(reg.productName);
    const variant = reg.variantName === "Standard" ? [] : strip(reg.variantName);
    const contained = name.length ? name.filter((w) => printed.includes(w)).length / name.length : 0;
    const sim = Math.max(similarity(name, printed), similarity([...name, ...variant], printed));
    const ok = contained >= 0.8 || sim >= 0.8;
    const clearlyOther = contained < 0.4 && sim < 0.4;
    push("product", ok ? "consistent" : clearlyOther && obs.productName.status === "read" ? "conflict" : "uncertain", reg.productName, on, obs.productName.view,
      ok ? "Matches." : clearlyOther ? `The photos show "${on}".` : "Partly matches — check it.");
  }
  // Size — compared as a quantity
  const os = obs.netContent.value;
  const same = os ? sameQuantity(os, reg.netContent) : null;
  if (!os) push("size", unread(obs.netContent) ? "unreadable" : "missing", reg.netContent, null, null, "Size not readable in these photos.");
  else if (same === true) push("size", "consistent", reg.netContent, os, obs.netContent.view, "Matches.");
  else if (same === false && obs.netContent.status === "read") push("size", "conflict", reg.netContent, os, obs.netContent.view, `The photos show ${os}, the product is registered as ${reg.netContent}.`);
  else push("size", quantity(os) ? "uncertain" : "unreadable", reg.netContent, os, obs.netContent.view, "Couldn't compare the size — check it.");
  // Variant / flavour / formulation
  const ov = obs.variant.value;
  const regVariant = reg.variantName === "Standard" ? null : reg.variantName;
  if (regVariant) {
    const seen = [...words(ov ?? ""), ...words(on ?? "")];
    const vw = words(regVariant);
    const inPack = vw.length > 0 && vw.every((w) => seen.includes(w));
    if (inPack) push("variant", "consistent", regVariant, ov ?? on, obs.variant.view ?? obs.productName.view, "Matches.");
    else if (ov && obs.variant.status === "read" && similarity(vw, words(ov)) < 0.5) push("variant", "conflict", regVariant, ov, obs.variant.view, `The photos show the variant "${ov}".`);
    else push("variant", ov ? "uncertain" : unread(obs.variant) ? "unreadable" : "missing", regVariant, ov, obs.variant.view, ov ? "Partly matches — check it." : "Variant not readable in these photos.");
  } else if (ov) {
    // The record names no variant but the pack does: worth a look (record it as the variant if it's part of the identity).
    push("variant", "uncertain", null, ov, obs.variant.view, `The pack names a variant ("${ov}") that the product record doesn't.`, false);
  }
  // Manufacturer
  const om = obs.manufacturer.value;
  if (reg.manufacturer && om) {
    const s = Math.max(similarity(words(om), words(reg.manufacturer)), words(reg.manufacturer).filter((w) => words(om).includes(w)).length / Math.max(1, words(reg.manufacturer).length));
    push("manufacturer", s >= 0.6 ? "consistent" : s < 0.2 && obs.manufacturer.status === "read" ? "conflict" : "uncertain", reg.manufacturer, om, obs.manufacturer.view,
      s >= 0.6 ? "Matches." : s < 0.2 ? `The photos name "${om}" as manufacturer.` : "Partly matches — check it.");
  } else if (!om) push("manufacturer", unread(obs.manufacturer) ? "unreadable" : "missing", reg.manufacturer, null, null, "Manufacturer not readable in these photos.");
  // Barcode — only when both sides have one (a missing barcode never blocks)
  if (obs.barcodes.length && reg.barcodes.length) {
    const hit = obs.barcodes.some((b) => reg.barcodes.includes(b));
    push("barcode", hit ? "consistent" : "conflict", reg.barcodes.join(", "), obs.barcodes.join(", "), null, hit ? "Matches." : "The photos show a different barcode.");
  } else if (obs.barcodes.length) push("barcode", "uncertain", null, obs.barcodes.join(", "), null, "Barcode read — not yet recorded for this product.", false);
  else push("barcode", obs.unreadableBarcodes.length ? "unreadable" : "missing", reg.barcodes.join(", ") || null, null, null, obs.unreadableBarcodes.length ? "A barcode is visible but couldn't be read." : "No barcode readable in these photos.");

  const blocked = items.some((i) => i.material);
  const readable = items.some((i) => i.state === "consistent" || i.state === "conflict" || i.state === "uncertain");
  return { items, blocked, summary: blocked ? "conflicts" : !readable ? "nothing_readable" : items.some((i) => i.state === "uncertain") ? "needs_attention" : "consistent" };
}

/**
 * "Correct the product details" (Phase 33): the edit-form values the stored photo reading supports, for the details
 * that clearly DIFFER from the record (state "conflict" — read clearly, not merely uncertain or unreadable). Details
 * that match, or that the photos don't clearly show, are left as they are. Pure: no AI request, nothing saved — the
 * form is only pre-filled and the administrator reviews and saves it. Barcodes have no field in the edit form: a
 * barcode conflict is reported, never applied.
 */
export type CorrectableField = "productName" | "brand" | "size" | "variantName" | "manufacturer";
export interface Correction { field: CorrectableField; label: string; value: string; was: string | null }
export function photoCorrections(reg: RegisteredProduct, report: ConsistencyReport): Correction[] {
  const out: Correction[] = [];
  const get = (k: ConsistencyItem["key"]) => report.items.find((i) => i.key === k && i.state === "conflict" && !!i.observed?.trim());
  const brand = get("brand")?.observed?.trim() ?? reg.brand;
  const size = get("size")?.observed?.trim() ?? reg.netContent;
  const b = get("brand");
  if (b) out.push({ field: "brand", label: "Brand", value: brand, was: reg.brand });
  const s = get("size");
  if (s) out.push({ field: "size", label: "Size", value: size, was: reg.netContent });
  const p = get("product");
  // The form's product name is the full printed name (brand + name + size); keep the parts the photo name lacks.
  const current = `${reg.brand} ${reg.productName} ${reg.netContent}`;
  if (p || b || s) {
    let name = (p?.observed ?? reg.productName).trim();
    if (!words(name).some((w) => words(brand).includes(w))) name = `${brand} ${name}`;
    if (!quantity(name)) name = `${name} ${size}`;
    name = name.replace(/\s+/g, " ").trim();
    if (name !== current) out.push({ field: "productName", label: "Product name", value: name, was: current });
  }
  const v = get("variant");
  if (v?.observed) out.push({ field: "variantName", label: "Variant / flavour", value: v.observed.trim(), was: reg.variantName === "Standard" ? null : reg.variantName });
  const m = get("manufacturer");
  if (m?.observed) out.push({ field: "manufacturer", label: "Manufacturer", value: m.observed.trim(), was: reg.manufacturer });
  return out;
}
