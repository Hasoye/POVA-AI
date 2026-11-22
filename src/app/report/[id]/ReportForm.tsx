"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import styles from "@/components/forms.module.css";

/** PRD §38 report form. Every field is optional; location is a general area the user types, never GPS. */
export function ReportForm({ scanId }: { scanId: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const today = new Date().toISOString().slice(0, 10);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setState("sending");
    const fd = new FormData(e.currentTarget);
    fd.delete("images");
    files.forEach((f) => fd.append("images", f));
    const res = await fetch(`/api/scans/${scanId}/report`, { method: "POST", body: fd });
    if (res.ok || res.status === 409) return setState("done");
    setState("idle");
    const code = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    setError(code === "invalid_image" ? "Photos must be JPEG, PNG or WebP." : code === "too_large" ? "Photos must be under 10 MB each." : code === "rate_limited" ? "Too many reports. Please try again later." : "Something went wrong. Please try again.");
  }

  if (state === "done") {
    return (
      <div className={styles.done} data-testid="report-done">
        <p className={styles.cardTitle}>Thank you for your report.</p>
        <p className={styles.cardSub}>Our team reviews every report. Reports are treated as unverified until they are checked, and we never publicly name a seller based on a report alone.</p>
        <Link href="/history" className={styles.submit}>Back to my scans</Link>
      </div>
    );
  }
  return (
    <form className={styles.card} onSubmit={submit} data-testid="report-form">
      <label className={styles.field}><span className={styles.label}>Where did you buy it? <span className={styles.optional}>(optional)</span></span>
        <input name="whereBought" className={styles.input} maxLength={200} placeholder="e.g. a market stall, an online store" data-testid="report-where" /></label>
      <label className={styles.field}><span className={styles.label}>General location <span className={styles.optional}>(optional)</span></span>
        <input name="generalLocation" className={styles.input} maxLength={120} placeholder="e.g. Ikeja, Lagos" /></label>
      <label className={styles.field}><span className={styles.label}>Purchase date <span className={styles.optional}>(optional)</span></span>
        <input name="purchaseDate" type="date" max={today} className={styles.input} /></label>
      <div className={styles.field}><span className={styles.label}>Additional photos <span className={styles.optional}>(optional, up to 4)</span></span>
        <button type="button" className={styles.upload} onClick={() => fileRef.current?.click()}>
          <img src="/figma/upload-purple.svg" width={24} height={24} alt="" /> Click to upload
        </button>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden data-testid="report-files"
          onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 4))} />
        {files.length > 0 && <span className={styles.fileList}>{files.map((f) => f.name).join(", ")}</span>}
      </div>
      <label className={styles.field}><span className={styles.label}>Notes <span className={styles.optional}>(optional)</span></span>
        <textarea name="notes" className={styles.textarea} maxLength={2000} placeholder="What concerned you about this product?" /></label>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button className={styles.submit} disabled={state === "sending"} data-testid="report-submit">
        {state === "sending" ? "Sending…" : "Submit report"} <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} />
      </button>
    </form>
  );
}
