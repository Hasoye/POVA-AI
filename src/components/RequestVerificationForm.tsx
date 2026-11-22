"use client";
import Link from "next/link";
import { useState } from "react";
import styles from "./forms.module.css";

/**
 * PRD §39 — Figma 178:780 (form) / 178:1055 (thank you). The scan's own photos are attached automatically,
 * so the Figma "Upload product image" and "email" fields are not needed (the user is already verified).
 */
export function RequestVerificationForm({ scanId, alreadyRequested }: { scanId: string; alreadyRequested: boolean }) {
  const [productName, setProductName] = useState("");
  const [manufacturerName, setManufacturerName] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">(alreadyRequested ? "done" : "idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    setError(null);
    const res = await fetch(`/api/scans/${scanId}/request`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ productName, manufacturerName: manufacturerName || undefined })
    });
    if (res.ok || res.status === 409) return setState("done");
    setState("error");
    setError(res.status === 429 ? "Too many requests. Please try again later." : "Something went wrong. Please try again.");
  }

  if (state === "done") {
    return (
      <div className={styles.done} data-testid="request-done">
        <p className={styles.cardTitle}>Thank you for your submission.</p>
        <p className={styles.cardSub}>Our team will look for trusted references for this product. Requests help us decide which products to add first.</p>
        <Link href="/scan" className={styles.submit}>Verify another product <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} /></Link>
      </div>
    );
  }
  return (
    <form className={styles.card} onSubmit={submit} data-testid="request-form">
      <p className={styles.cardTitle}>Notify us about this product</p>
      <p className={styles.cardSub}>We independently verify and add official product versions to our trusted references. Tell us what this product is.</p>
      <label className={styles.field}>
        <span className={styles.label}>Product name</span>
        <input className={styles.input} value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="Enter name" required minLength={2} maxLength={160} data-testid="request-product" />
      </label>
      <label className={styles.field}>
        <span className={styles.label}>Manufacturer / Company <span className={styles.optional}>(optional)</span></span>
        <input className={styles.input} value={manufacturerName} onChange={(e) => setManufacturerName(e.target.value)} placeholder="Enter name" maxLength={160} />
      </label>
      <p className={styles.hint}>The photos from this scan are included with your request.</p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button className={styles.submit} disabled={state === "sending" || productName.trim().length < 2} data-testid="request-submit">
        {state === "sending" ? "Submitting…" : "Submit"} <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} />
      </button>
    </form>
  );
}
