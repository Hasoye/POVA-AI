"use client";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { clearRequestDraft, readRequestDraft, saveRequestDraft } from "@/lib/request-draft";
import { TrashIcon } from "./Icons";
import styles from "./forms.module.css";

const MAX_IMAGES = 3;
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** One short line: how many more images, which types, how large (the limits themselves are unchanged). */
export function uploadHint(remaining: number): string {
  if (remaining <= 0) return `${MAX_IMAGES} images added · JPG, PNG, WebP · 10 MB each`;
  if (remaining >= MAX_IMAGES) return `Up to ${MAX_IMAGES} images · JPG, PNG, WebP · 10 MB each`;
  return `${remaining} more image${remaining === 1 ? "" : "s"} · JPG, PNG, WebP · 10 MB each`;
}

type Errors = Partial<Record<"productName" | "notifyEmail" | "images" | "form", string>>;

/**
 * What the server's reply means. ONLY a 201 JSON reply carrying the new request's id is a confirmed save; a 409
 * "already_requested" means an earlier submission for this scan is already saved. Anything else — another 2xx (e.g. a
 * page served by a proxy, a sign-in page after a redirect), a redirect (not followed: redirect "manual"), an error,
 * or no reply — is NOT a success, and the form stays filled in.
 */
export type SubmitOutcome = "saved" | "already" | "offline" | "expired" | "invalid_email" | "invalid_image" | "rate_limited"
  | "not_found" | "unavailable" | "unconfirmed" | "outcome_unknown" | "scan_photo_unavailable";
export async function interpretSubmit(res: Response | null): Promise<SubmitOutcome> {
  if (!res) return "offline";
  if (res.type === "opaqueredirect" || res.status === 0) return "unconfirmed";
  const isJson = (res.headers.get("content-type") ?? "").includes("application/json");
  const body = isJson ? ((await res.json().catch(() => null)) as { ok?: unknown; requestId?: unknown; error?: unknown } | null) : null;
  if (res.status === 201 && body?.ok === true && typeof body.requestId === "string" && body.requestId.length > 0) return "saved";
  if (res.status === 409 && body?.error === "already_requested") return "already";
  if (res.status === 401) return "expired";
  if (body?.error === "invalid_email") return "invalid_email";
  if (body?.error === "invalid_image" || res.status === 413) return "invalid_image";
  if (res.status === 429) return "rate_limited";
  if (res.status === 404 && body?.error === "not_found") return "not_found";
  if (res.status === 422 && body?.error === "scan_photo_unavailable") return "scan_photo_unavailable";
  if (res.status === 503 && body?.error === "outcome_unknown") return "outcome_unknown";
  if (res.status === 503) return "unavailable";
  return "unconfirmed";
}

/** What the scan already read (server-side, from the stored scan): empty strings / null when it wasn't read. */
export interface RequestPrefill { productName: string; manufacturerName: string; image: { id: string } | null }

/**
 * Product not found — notify-us form + thank-you state (designs: mobile/desktop "Product not found" and "Thank you").
 * Prefilled from the scan (product name, manufacturer, and the clearest product photo, attached by default and
 * shown as a preview — removable or replaceable). Everything stays editable; nothing unknown is invented.
 * "Upload product image" adds optional extra photos (scan photo + extras ≤ 3).
 * Email is prefilled for email-verified users (editable) and required so we can notify them.
 */
export function RequestVerificationForm({ scanId, alreadyRequested, defaultEmail = "", header, prefill, draftOwner = "" }: {
  scanId: string; alreadyRequested: boolean; defaultEmail?: string;
  /** Opaque per-account tag (server-computed) that scopes browser drafts to the signed-in account. */
  draftOwner?: string;
  /** Page heading shown above the form; the thank-you state replaces it. */
  header?: ReactNode;
  prefill?: RequestPrefill;
}) {
  // Initial values only: what the person types afterwards is never overwritten.
  const [productName, setProductName] = useState(prefill?.productName ?? "");
  const [manufacturerName, setManufacturerName] = useState(prefill?.manufacturerName ?? "");
  const [scanImage, setScanImage] = useState<{ id: string } | null>(prefill?.image ?? null);
  const replacing = useRef(false);
  const [email, setEmail] = useState(defaultEmail);
  const [files, setFiles] = useState<File[]>([]);
  const [state, setState] = useState<"idle" | "sending" | "done" | "already">(alreadyRequested ? "already" : "idle");
  const [errors, setErrors] = useState<Errors>({});
  const sending = useRef(false); // one submission at a time, even before React re-renders the disabled button
  const restored = useRef(false);

  // The typed product name and manufacturer survive an expired sign-in, a reload or a failed attempt (this tab only,
  // this account only, 24 h; cleared once saved). The email and photos are never kept in the browser: the email comes
  // back from the account, extra photos are added again. See src/lib/request-draft.ts.
  useEffect(() => {
    if (restored.current || !draftOwner) return;
    restored.current = true;
    if (alreadyRequested) { clearRequestDraft(draftOwner, scanId); readRequestDraft(draftOwner, scanId); return; }
    const d = readRequestDraft(draftOwner, scanId);
    if (d) { setProductName(d.p); setManufacturerName(d.m); }
  }, [scanId, alreadyRequested, draftOwner]);
  function saveDraft(next: { p?: string; m?: string }) {
    if (draftOwner) saveRequestDraft(draftOwner, scanId, { p: next.p ?? productName, m: next.m ?? manufacturerName });
  }
  const fileInput = useRef<HTMLInputElement>(null);
  const uid = useId();

  const keptScan = scanImage ? 1 : 0;
  function addFiles(list: FileList | null) {
    if (!list) return;
    // "Replace" swaps the scan photo for the person's own photo; otherwise photos are added alongside it.
    const dropScan = replacing.current && Array.from(list).some((f) => TYPES.includes(f.type) && f.size <= MAX_BYTES);
    replacing.current = false;
    const room = MAX_IMAGES - (dropScan ? 0 : keptScan);
    const next = [...files];
    let problem: string | undefined;
    for (const f of Array.from(list)) {
      if (!TYPES.includes(f.type)) { problem = "Use a JPG, PNG or WebP image."; continue; }
      if (f.size > MAX_BYTES) { problem = "Each image must be 10 MB or smaller."; continue; }
      if (next.length >= room) { problem = `You can add up to ${MAX_IMAGES} images.`; break; }
      if (!next.some((n) => n.name === f.name && n.size === f.size)) next.push(f);
    }
    if (dropScan) setScanImage(null);
    setFiles(next);
    setErrors((e) => ({ ...e, images: problem }));
    if (fileInput.current) fileInput.current.value = "";
  }

  function validate(): Errors {
    const e: Errors = {};
    if (productName.trim().length < 2) e.productName = "Enter the product name (at least 2 characters).";
    if (!EMAIL_RE.test(email.trim())) e.notifyEmail = email.trim() ? "Enter a valid email address." : "Enter your email address so we can notify you.";
    return e;
  }

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      document.getElementById(`${uid}-${e.productName ? "product" : "email"}`)?.focus();
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setState("sending");
    const body = new FormData();
    body.set("productName", productName.trim());
    if (manufacturerName.trim()) body.set("manufacturerName", manufacturerName.trim());
    body.set("notifyEmail", email.trim());
    if (scanImage) body.set("scanImageId", scanImage.id); // the scan's own photo, by reference (copied server-side)
    for (const f of files) body.append("images", f);
    const res = await fetch(`/api/scans/${scanId}/request`, {
      method: "POST", body, redirect: "manual", cache: "no-store", headers: { accept: "application/json" }
    }).catch(() => null);
    const outcome = await interpretSubmit(res);
    sending.current = false;
    if (outcome === "saved" || outcome === "already") {
      if (draftOwner) clearRequestDraft(draftOwner, scanId);
      return setState(outcome === "saved" ? "done" : "already");
    }
    setState("idle");
    saveDraft({});
    if (outcome === "scan_photo_unavailable") {
      // The kept scan photo is gone (e.g. removed after the retention period). Nothing was sent; the photo is taken off
      // the form so the person can see it and submit again without it, or add a photo of their own.
      setScanImage(null);
      return setErrors({ images: "The photo from your scan is no longer available, so your request wasn't sent. It has been removed from the form — submit again without it, or add a photo." });
    }
    if (outcome === "invalid_email") return setErrors({ notifyEmail: "Enter a valid email address." });
    if (outcome === "invalid_image") return setErrors({ images: "One of the images couldn't be used. Remove it and try another photo." });
    const form: Record<Exclude<SubmitOutcome, "saved" | "already" | "invalid_email" | "invalid_image" | "scan_photo_unavailable">, string> = {
      offline: "You appear to be offline. Your request wasn't sent — check your connection and try again.",
      expired: "Your sign-in has expired, so your request wasn't sent. Sign in again and submit — what you typed is kept.",
      rate_limited: "Too many requests. Your request wasn't sent — please try again later.",
      not_found: "We couldn't find this scan in your account, so your request wasn't sent.",
      unavailable: "We couldn't save your request just now, so nothing was sent. Please try again in a moment.",
      unconfirmed: "We couldn't confirm that your request was saved. Please try again.",
      outcome_unknown: "We couldn't confirm whether your request was saved. Please try again in a moment — if it was saved, we'll tell you."
    };
    setErrors({ form: form[outcome] });
  }

  if (state === "done" || state === "already") return <RequestSubmitted already={state === "already"} />;

  return (
    <>
    {header}
    <form id="notify-form" className={`${styles.card} ${styles.notifyTarget}`} onSubmit={submit} noValidate data-testid="request-form">
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Notify us about this product</h2>
        <p className={styles.cardSub} data-testid="request-intro">We&rsquo;ll review this product and notify you.</p>
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${uid}-product`}>Product name</label>
        <input id={`${uid}-product`} className={styles.input} value={productName} onChange={(e) => { setProductName(e.target.value); saveDraft({ p: e.target.value }); setErrors((x) => ({ ...x, productName: undefined })); }}
          placeholder="Enter name" maxLength={160} autoComplete="off" aria-invalid={!!errors.productName}
          aria-describedby={errors.productName ? `${uid}-product-err` : undefined} data-testid="request-product" />
        {errors.productName && <p id={`${uid}-product-err`} className={styles.error} data-testid="request-product-error">{errors.productName}</p>}
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${uid}-maker`}>Manufacturer / Company <span className={styles.optional}>(optional)</span></label>
        <input id={`${uid}-maker`} className={styles.input} value={manufacturerName} onChange={(e) => { setManufacturerName(e.target.value); saveDraft({ m: e.target.value }); }} placeholder="Enter name" maxLength={160} autoComplete="organization" data-testid="request-manufacturer" />
      </div>
      <div className={styles.field}>
        <span className={styles.label} id={`${uid}-upload-label`}>Upload product image <span className={styles.optional}>(optional)</span></span>
        {scanImage && (
          <div className={styles.scanPhoto} data-testid="request-scan-photo">
            <img src={`/api/scans/${scanId}/images/${scanImage.id}`} alt="Product photo from your scan" className={styles.scanThumb} data-testid="request-scan-photo-img" />
            <span className={styles.scanPhotoActions}>
              <button type="button" className={styles.textBtn} aria-label="Replace the photo from your scan" data-testid="request-scan-photo-replace"
                onClick={() => { replacing.current = true; fileInput.current?.click(); }}>Replace</button>
              <button type="button" className={styles.fileRemove} aria-label="Remove the photo from your scan" data-testid="request-scan-photo-remove"
                onClick={() => setScanImage(null)}>
                <TrashIcon size={18} />
              </button>
            </span>
          </div>
        )}
        {files.length > 0 && (
          <ul className={styles.fileList} aria-label="Selected images" data-testid="request-files">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className={styles.fileRow}>
                <span className={styles.fileName}>{f.name}</span>
                <button type="button" className={styles.fileRemove} aria-label={`Remove ${f.name}`} data-testid="request-file-remove"
                  onClick={() => { setFiles(files.filter((_, j) => j !== i)); setErrors((x) => ({ ...x, images: undefined })); }}>
                  <TrashIcon size={18} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {files.length + keptScan < MAX_IMAGES && (
          <button type="button" className={styles.upload} onClick={() => fileInput.current?.click()} aria-describedby={`${uid}-upload-label`} data-testid="request-upload">
            <img src="/figma/upload-purple.svg" alt="" width={20} height={20} />Click to upload
          </button>
        )}
        <input ref={fileInput} type="file" accept={TYPES.join(",")} multiple hidden onChange={(e) => addFiles(e.target.files)} data-testid="request-file-input" />
        {errors.images
          ? <p className={styles.error} data-testid="request-images-error">{errors.images}</p>
          : <p className={styles.hint} data-testid="request-upload-hint">{uploadHint(MAX_IMAGES - keptScan - files.length)}</p>}
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${uid}-email`}>Your email address</label>
        <input id={`${uid}-email`} type="email" inputMode="email" autoComplete="email" className={styles.input} value={email}
          onChange={(e) => { setEmail(e.target.value); setErrors((x) => ({ ...x, notifyEmail: undefined })); }} placeholder="Enter email" maxLength={254}
          aria-invalid={!!errors.notifyEmail} aria-describedby={`${uid}-email-help`} data-testid="request-email" />
        {errors.notifyEmail
          ? <p id={`${uid}-email-help`} className={styles.error} data-testid="request-email-error">{errors.notifyEmail}</p>
          : <p id={`${uid}-email-help`} className={styles.hint} data-testid="request-email-hint">We&rsquo;ll email you when it&rsquo;s available.</p>}
      </div>
      {errors.form && <p className={styles.error} role="alert" data-testid="request-error">{errors.form}</p>}
      <button className={styles.submit} disabled={state === "sending"} data-testid="request-submit">
        {state === "sending" ? "Submitting…" : "Submit"} <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} />
      </button>
    </form>
    </>
  );
}

/** Thank-you state + "Spot the original" promo (Play now opens the game). */
export function RequestSubmitted({ already = false }: { already?: boolean }) {
  return (
    <div className={styles.doneWrap} data-testid="request-done" data-state={already ? "already" : "saved"}>
      <div className={styles.done}>
        <h2 className={styles.doneTitle} tabIndex={-1} ref={(el) => el?.focus()}>Thank you for your submission.</h2>
        {already && <p className={styles.doneSub} data-testid="request-already">We already have your request for this scan.</p>}
        <p className={styles.doneSub}>Our team will verify the official product version, and you&apos;ll be notified via email once it&apos;s added to our database.</p>
        <Link href="/scan" className={styles.submit} data-testid="request-verify-another">Verify another product <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} /></Link>
      </div>
      <aside className={styles.promo} aria-labelledby="promo-title" data-testid="game-promo">
        <span className={styles.promoIcon} aria-hidden>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.4" fill="#fff" />
            <path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3" />
          </svg>
        </span>
        <div className={styles.promoText}>
          <h3 id="promo-title" className={styles.promoTitle}>Spot the original</h3>
          <p className={styles.promoSub}>Think you can tell the real from the fake? Prove it and earn points.</p>
        </div>
        <Link href="/game" className={styles.promoCta} data-testid="game-promo-cta">Play now <img src="/figma/arrow-right-purple.svg" alt="" width={18} height={18} /></Link>
      </aside>
    </div>
  );
}
