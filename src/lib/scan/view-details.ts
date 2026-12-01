import type { EvidenceItem } from "./evidence";
import { DETAIL_LABELS, type ExtraDetail, type UnclearReason } from "./inspection";

/**
 * What ONE photo actually showed, for its card in the guided upload (Phase 33). Built only from what the server stored
 * for that photo — its own evidence items, the values read from it, a barcode decoded from it, extra details seen on
 * it and details it showed but couldn't read. Nothing is inferred from the slot the photo was put in, nothing from
 * other photos, and no value is ever invented (a detail seen without a stored value is listed without one).
 */
export interface ViewDetail { key: string; label: string; value: string | null; state: "read" | "unclear" | "partial" }

export interface ViewDetailInput {
  found: EvidenceItem[];
  /** Values read from this photo: brand, product_name, net_content, variant, manufacturer (as stored). */
  observed: Partial<Record<"brand" | "product_name" | "net_content" | "variant" | "manufacturer", string>>;
  /** A barcode decoded from this photo. */
  barcode: string | null;
  extras?: ExtraDetail[];
  unclear?: { detail: string; reason: UnclearReason }[];
}

const clean = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);

export function viewDetails(i: ViewDetailInput): ViewDetail[] {
  const out: ViewDetail[] = [];
  const add = (key: string, label: string, value: string | null, state: ViewDetail["state"] = "read") => {
    if (!out.some((d) => d.key === key)) out.push({ key, label, value, state });
  };
  const o = i.observed;
  if (clean(o.product_name)) add("product_name", "Product", clean(o.product_name));
  if (clean(o.brand)) add("brand", "Brand", clean(o.brand));
  if (clean(o.net_content)) add("net_content", "Net content", clean(o.net_content));
  if (clean(o.variant)) add("variant", "Variant", clean(o.variant));
  if (i.found.includes("product_identity") && !out.some((d) => d.key === "product_name" || d.key === "brand")) add("product_name", "Product name", null);
  if (clean(o.manufacturer)) add("manufacturer", "Manufacturer", clean(o.manufacturer));
  else if (i.found.includes("manufacturer")) add("manufacturer", "Manufacturer details", null);
  if (clean(i.barcode)) add("barcode", "Barcode", clean(i.barcode));
  else if (i.found.includes("barcode")) add("barcode", "Barcode", null);
  if (i.found.includes("batch_expiry")) add("batch_expiry", "Batch / expiry date", null);
  for (const e of i.extras ?? []) add(e, DETAIL_LABELS[e], null);
  // Seen but not read: said so, never listed as captured.
  for (const u of i.unclear ?? []) {
    const key = u.detail === "product_identity" ? "product_name" : u.detail;
    if (out.some((d) => d.key === key)) continue;
    const label = DETAIL_LABELS[u.detail as keyof typeof DETAIL_LABELS] ?? u.detail.replace(/_/g, " ");
    add(key, label, null, u.reason === "partially_visible" ? "partial" : "unclear");
  }
  return out;
}
