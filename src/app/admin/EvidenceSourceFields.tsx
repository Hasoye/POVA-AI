"use client";
import { useState } from "react";
import { EVIDENCE_SOURCES } from "@/lib/admin/presentation";
import styles from "./admin.module.css";

/** Evidence source, plus link and original-or-repost — asked only for sources that can be online (never a physical sample). */
export function EvidenceSourceFields({ originals }: { originals: { id: string; url: string }[] }) {
  const [source, setSource] = useState("");
  const online = EVIDENCE_SOURCES.find((s) => s.key === source)?.online ?? false;
  return (
    <>
      <label className={styles.field}>Evidence source
        <select name="evidenceSource" className={styles.select} required value={source} onChange={(e) => setSource(e.target.value)} data-testid="pattern-source">
          <option value="" disabled>Choose…</option>
          {EVIDENCE_SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select></label>
      {online && (
        <>
          <label className={styles.field}>Source link · optional
            <input name="sourceUrl" type="url" className={styles.input} placeholder="https://" maxLength={2000} data-testid="pattern-url" /></label>
          <label className={styles.field}>Original or repost?<span className={styles.hint}>Reposts don&rsquo;t count as independent</span>
            <select name="originalSourceId" className={styles.select} defaultValue="" data-testid="pattern-repost">
              <option value="">Original source</option>
              {originals.map((o) => <option key={o.id} value={o.id}>Repost of {o.url.replace(/^https?:\/\//, "").slice(0, 50)}</option>)}
            </select></label>
        </>
      )}
    </>
  );
}
