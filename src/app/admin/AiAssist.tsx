"use client";
import { useEffect, useRef, useState } from "react";
import { formatPackDate } from "@/lib/references/dates";
import type { Suggestions, TextFieldValue } from "@/lib/references/extraction";
import styles from "./admin.module.css";

/**
 * AI-assisted registration (Add product). After the packaging photos are uploaded, ONE request reads what is printed
 * on them; the suggestions are shown here and put into EMPTY fields only. A field the admin already filled is never
 * overwritten: the difference is shown with a "Use this" button. Unclear readings are offered, never filled in.
 * Nothing is saved until the admin saves the form, and saving never trusts or enables anything.
 */
type Row = { field: string; label: string; value: string; status: "read" | "unclear" | "not_visible"; view: string | null };
type Outcome = { row: Row; result: "filled" | "kept" | "same" | "offered" | "not_visible"; current?: string; replaced?: string };

const VIEW: Record<string, string> = { front: "front", back: "back", barcode: "barcode photo", batch_expiry: "batch / expiry photo" };
const CATEGORY: Record<string, string> = { packaged_food: "Packaged food", cosmetics: "Cosmetics", personal_care: "Personal care", consumer_goods: "Consumer goods", medicine: "Medicine", other: "Other" };

function setValue(el: HTMLInputElement | HTMLSelectElement, v: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}
const same = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, " ").trim() === b.toLowerCase().replace(/\s+/g, " ").trim();

function rows(s: Suggestions): Row[] {
  const t = (field: string, label: string, f: TextFieldValue): Row => ({ field, label, value: f.value ?? "", status: f.status, view: f.view });
  // The "Product name" field is the full name as printed (brand + name + size): compose it from the parts read.
  const name = s.productName.value
    ? [s.brand.value && !s.productName.value.toLowerCase().startsWith(s.brand.value.toLowerCase()) ? s.brand.value : "", s.productName.value,
       s.netContent.value && !s.productName.value.includes(s.netContent.value) ? s.netContent.value : ""].filter(Boolean).join(" ")
    : "";
  const date = (field: string, label: string, d: Suggestions["manufactured"]): Row => ({
    field, label, value: d.date ? formatPackDate(d.date.iso, d.date.precision) : d.text ?? "", status: d.status, view: null
  });
  return [
    { field: "productName", label: "Product name", value: name, status: s.productName.status, view: s.productName.view },
    t("brand", "Brand", s.brand),
    t("size", "Size", s.netContent),
    t("variantName", "Variant / flavour", s.variant),
    { field: "category", label: "Category", value: s.category.value ?? "", status: s.category.status, view: null },
    t("manufacturer", "Manufacturer", s.manufacturer),
    { field: "barcode", label: "Barcode", value: s.barcodes[0] ?? s.unreadableBarcodes[0] ?? "", status: s.barcodes[0] ? "read" : s.unreadableBarcodes[0] ? "unclear" : "not_visible", view: null },
    t("batchLot", "Batch / lot", s.batchLot),
    date("manufacturedOn", "Manufacture date", s.manufactured),
    date("expiresOn", "Expiry date", s.expiry)
  ];
}

const photoTokens = (form: HTMLFormElement) => Array.from(form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name^="upload_"]'))
  .filter((i) => i.name !== "upload_provenance" && i.value).map((i) => i.value);
/** What the reading depends on: the uploaded photos plus any saved photos marked for removal. */
const photoSignature = (form: HTMLFormElement) => [...photoTokens(form),
  ...Array.from(form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="removePhoto"]')).map((i) => `-${i.value}`)].join("|");

export function AiAssist() {
  const [state, setState] = useState<{ s: "idle" } | { s: "reading" } | { s: "done"; outcomes: Outcome[]; extra: string[]; reading: string; reused: boolean } | { s: "failed"; message: string }>({ s: "idle" });
  // Phase 33: a reading belongs to the exact photos it read. If a photo is replaced or removed afterwards, the
  // reading is dropped (its suggestions and the record submitted with the form) — read again for the new photos.
  const [stale, setStale] = useState(false);
  const readFor = useRef<string>("");
  const root = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    const onChange = () => {
      // The slot's hidden grant updates on the next render; compare once it has.
      requestAnimationFrame(() => { if (readFor.current && photoSignature(form) !== readFor.current) setStale(true); });
    };
    form.addEventListener("pova-photo-change", onChange);
    return () => form.removeEventListener("pova-photo-change", onChange);
  }, []);

  async function readPhotos(btn: HTMLButtonElement) {
    const form = btn.closest("form");
    if (!form) return;
    // Packaging photo slots only (upload_<view>); proof of purchase is never sent for reading.
    const tokens = photoTokens(form);
    if (!tokens.length) { setState({ s: "failed", message: "Upload at least the front photo first." }); return; }
    setState({ s: "reading" });
    setStale(false);
    readFor.current = photoSignature(form);
    const res = await fetch("/api/admin/extract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { suggestions?: Suggestions; reading?: string; reused?: boolean; message?: string } | null;
    if (!res?.ok || !body?.suggestions || !body.reading) { readFor.current = ""; setState({ s: "failed", message: body?.message ?? "The photos couldn't be read. Fill in the details yourself." }); return; }
    // Photos changed (added, replaced or removed) while they were being read: this late answer is about photos that
    // are no longer the form's — nothing from it is filled in or offered (Phase 34).
    if (photoSignature(form) !== readFor.current) {
      readFor.current = "";
      setState({ s: "failed", message: "The photos changed while they were being read. Read them again." });
      return;
    }
    // Decide from what the form held BEFORE anything is filled in (filling the name re-derives brand and size).
    const field = (name: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    const before = new Map(rows(body.suggestions).map((r) => [r.field, field(r.field)?.value.trim() ?? ""]));
    const outcomes: Outcome[] = rows(body.suggestions).map((row) => {
      if (row.status === "not_visible" || !row.value) return { row, result: "not_visible" };
      const el = field(row.field);
      if (!el) return { row, result: "offered" };
      const current = before.get(row.field) ?? "";
      if (current && same(current, row.value)) return { row, result: "same", current };
      // Never overwrite what the admin typed; never auto-fill an unclear reading.
      if (current || row.status !== "read") return { row, result: current ? "kept" : "offered", current };
      setValue(el, row.value);
      return { row, result: "filled" };
    });
    const s = body.suggestions;
    const extra = [
      s.countryOfManufacture.value ? `Made in: ${s.countryOfManufacture.value}` : "",
      ...s.securityMarkings.map((m) => `Security marking: ${m}`),
      ...s.regulatoryMarkings.map((m) => `Regulatory marking: ${m}`),
      ...s.otherIdentifiers.map((o) => `${o.label}: ${o.value}`),
      ...s.barcodes.slice(1).map((b) => `Another barcode: ${b}`)
    ].filter(Boolean);
    setState({ s: "done", outcomes, extra, reading: body.reading, reused: body.reused === true });
  }

  function use(o: Outcome, btn: HTMLButtonElement) {
    const el = btn.closest("form")?.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${o.row.field}"]`);
    if (!el || state.s !== "done" || stale) return;
    setValue(el, o.row.value);
    setState({ ...state, outcomes: state.outcomes.map((x) => (x === o ? { ...x, result: "filled" } : x)) });
  }

  /**
   * "Use all photo readings": every detail the photos show CLEARLY and that differs from what is in the form replaces
   * it (each is marked); unclear readings stay offers, matching values stay as they are. Nothing is saved.
   */
  function useAll(btn: HTMLButtonElement) {
    const form = btn.closest("form");
    if (!form || state.s !== "done" || stale) return;
    const take = state.outcomes.filter((o) => o.result === "kept" && o.row.status === "read");
    for (const o of take) {
      const el = form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${o.row.field}"]`);
      if (el) setValue(el, o.row.value);
    }
    setState({ ...state, outcomes: state.outcomes.map((x) => (take.includes(x) ? { ...x, result: "filled", replaced: x.current } : x)) });
  }
  const differing = state.s === "done" ? state.outcomes.filter((o) => o.result === "kept" && o.row.status === "read").length : 0;

  const shown = (r: Row) => (r.field === "category" ? CATEGORY[r.value] ?? r.value : r.value);
  return (
    <fieldset ref={root} className={styles.formBlock} data-testid="ai-assist">
      <legend>Read details from photos · optional</legend>
      <p className={styles.hint}>Upload the packaging photos below, then let AI read what is printed. It fills in empty fields for you to check —
        it never changes what you typed, and saving never makes anything trusted.</p>
      <div className={styles.inline}>
        <button type="button" className={styles.btnGhost} disabled={state.s === "reading"} onClick={(e) => void readPhotos(e.currentTarget)} data-testid="ai-read">
          {state.s === "reading" ? "Reading photos…" : state.s === "done" ? "Read again" : "Read details from photos"}
        </button>
        {state.s === "done" && state.reused && <span className={styles.hint}>Same photos as before — reused the earlier reading.</span>}
      </div>
      {state.s === "failed" && <p className={styles.warnText} role="alert" data-testid="ai-read-problem">{state.message}</p>}
      {state.s === "done" && stale && (
        <p className={styles.warnText} role="status" data-testid="ai-read-stale">The photos changed since they were read. Read them again to get suggestions for these photos.</p>
      )}
      {state.s === "done" && !stale && (
        <>
          <input type="hidden" name="aiReading" value={state.reading} />
          {differing > 0 && (
            <div className={styles.inline}>
              <button type="button" className={styles.btnGhost} onClick={(e) => useAll(e.currentTarget)} data-testid="ai-use-all">Use all photo readings ({differing})</button>
              <span className={styles.hint}>Replaces only the details the photos show clearly and differently. Nothing is saved until you save.</span>
            </div>
          )}
          <ul className={styles.aiList} data-testid="ai-results">
            {state.outcomes.map((o) => (
              <li key={o.row.field} data-field={o.row.field} data-result={o.result}>
                <span className={styles.aiLabel}>{o.row.label}</span>
                {o.result === "not_visible" && <span className={styles.muted}>Not visible in the photos</span>}
                {o.result === "filled" && <span>{shown(o.row)} <span className={styles.aiTag} data-testid={o.replaced !== undefined ? `ai-updated-${o.row.field}` : undefined}>{o.replaced !== undefined ? `Updated from photo (was “${o.replaced}”)` : "Suggested — check it"}</span></span>}
                {o.result === "same" && <span>{shown(o.row)} <span className={styles.muted}>· matches what you entered</span></span>}
                {o.result === "kept" && (
                  <span className={styles.warnText}>Photo shows “{shown(o.row)}”, you entered “{o.current}”.{" "}
                    <button type="button" className={styles.linkButton} onClick={(e) => use(o, e.currentTarget)} data-testid={`ai-use-${o.row.field}`}>Use this</button></span>
                )}
                {o.result === "offered" && (
                  <span>{o.row.status === "unclear" ? <>Unclear — possibly “{shown(o.row)}”</> : shown(o.row)}{" "}
                    <button type="button" className={styles.linkButton} onClick={(e) => use(o, e.currentTarget)} data-testid={`ai-use-${o.row.field}`}>Use this</button></span>
                )}
                {o.row.view && o.result !== "not_visible" && <span className={styles.muted}> · {VIEW[o.row.view] ?? o.row.view.replace(/_/g, " ")}</span>}
              </li>
            ))}
          </ul>
          {state.extra.length > 0 && (
            <p className={styles.hint} data-testid="ai-extra">Also on the pack (not saved): {state.extra.join(" · ")}</p>
          )}
        </>
      )}
    </fieldset>
  );
}
