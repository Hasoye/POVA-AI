"use client";
import Link from "next/link";
import { useId, useRef, useState, type ReactNode } from "react";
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

/** What the scan already read (server-side, from the stored scan): empty strings / null when it wasn't read. */
export interface RequestPrefill { productName: string; manufacturerName: string; image: { id: string } | null }

/**
 * Product not found — notify-us form + thank-you state (designs: mobile/desktop "Product not found" and "Thank you").
 * Prefilled from the scan (product name, manufacturer, and the clearest product photo, attached by default and
 * shown as a preview — removable or replaceable). Everything stays editable; nothing unknown is invented.
 * "Upload product image" adds optional extra photos (scan photo + extras ≤ 3).
 * Email is prefilled for email-verified users (editable) and required so we can notify them.
 */
export function RequestVerificationForm({ scanId, alreadyRequested, defaultEmail = "", header, prefill }: {
  scanId: string; alreadyRequested: boolean; defaultEmail?: string;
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
  const [state, setState] = useState<"idle" | "sending" | "done">(alreadyRequested ? "done" : "idle");
  const [errors, setErrors] = useState<Errors>({});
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
    setState("sending");
    const body = new FormData();
    body.set("productName", productName.trim());
    if (manufacturerName.trim()) body.set("manufacturerName", manufacturerName.trim());
    body.set("notifyEmail", email.trim());
    if (scanImage) body.set("scanImageId", scanImage.id); // the scan's own photo, by reference (copied server-side)
    for (const f of files) body.append("images", f);
    const res = await fetch(`/api/scans/${scanId}/request`, { method: "POST", body }).catch(() => null);
    if (res && (res.ok || res.status === 409)) return setState("done");
    setState("idle");
    const code = res ? ((await res.json().catch(() => ({}))) as { error?: string }).error : undefined;
    if (code === "invalid_email") return setErrors({ notifyEmail: "Enter a valid email address." });
    if (code === "invalid_image" || res?.status === 413) return setErrors({ images: "One of the images couldn't be used. Remove it and try another photo." });
    setErrors({ form: !res ? "You appear to be offline. Check your connection and try again."
      : res.status === 429 ? "Too many requests. Please try again later." : "Something went wrong. Please try again." });
  }

  if (state === "done") return <RequestSubmitted />;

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
        <input id={`${uid}-product`} className={styles.input} value={productName} onChange={(e) => { setProductName(e.target.value); setErrors((x) => ({ ...x, productName: undefined })); }}
          placeholder="Enter name" maxLength={160} autoComplete="off" aria-invalid={!!errors.productName}
          aria-describedby={errors.productName ? `${uid}-product-err` : undefined} data-testid="request-product" />
        {errors.productName && <p id={`${uid}-product-err`} className={styles.error} data-testid="request-product-error">{errors.productName}</p>}
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${uid}-maker`}>Manufacturer / Company <span className={styles.optional}>(optional)</span></label>
        <input id={`${uid}-maker`} className={styles.input} value={manufacturerName} onChange={(e) => setManufacturerName(e.target.value)} placeholder="Enter name" maxLength={160} autoComplete="organization" data-testid="request-manufacturer" />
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
export function RequestSubmitted() {
  return (
    <div className={styles.doneWrap} data-testid="request-done">
      <div className={styles.done}>
        <h2 className={styles.doneTitle} tabIndex={-1} ref={(el) => el?.focus()}>Thank you for your submission.</h2>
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
