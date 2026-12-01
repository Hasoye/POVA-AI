"use client";
import { useEffect, useRef, useState } from "react";
import { initialStages, parseStages, STAGE_KEYS, STAGE_LABELS, type StageState } from "@/lib/scan/stages";
import { api } from "./api";
import { CheckIcon } from "../Icons";
import styles from "./Verifying.module.css";

/** Minimum time a stage is shown as active, so fast checks are readable without fake waiting. */
const HOLD_DONE_MS = 380;
const HOLD_SKIPPED_MS = 220;
/**
 * Once the server has FINISHED (the final stage list is in), the remaining checkmarks only replay work that is already
 * done: they advance quickly instead of each waiting 380 ms (measured floor before: 8 × 380 ms + 900 ms ≈ 3.9 s of
 * waiting after verification was already complete). Nothing is shown as done before the server says it is.
 */
const HOLD_FINAL_MS = 120;
const COMPLETE_MS = 400;
const POLL_MS = 450;

/**
 * Stage-based verification screen. Stages come from the server pipeline as it runs (polled from
 * /status, then the final list from /analyze). If the server is faster than a person can read, each
 * stage is held briefly; if it is slower (e.g. the reference comparison), the active stage waits on it.
 * No percentages and nothing that hints at the verdict before verification.
 */
export function VerificationProgress({ scanId, final, onFinished }: { scanId: string; final: StageState[] | null; onFinished: () => void }) {
  const [server, setServer] = useState<StageState[]>(initialStages);
  const [cursor, setCursor] = useState(0);
  const [complete, setComplete] = useState(false);
  const activeSince = useRef(Date.now());
  const finished = useRef(onFinished);
  finished.current = onFinished;

  // Live stage updates while the pipeline runs.
  useEffect(() => {
    if (final) {
      setServer(final);
      return;
    }
    let stop = false;
    const tick = async () => {
      try {
        const r = await api.status(scanId);
        const parsed = parseStages(r.stages);
        if (!stop && parsed) setServer(parsed);
      } catch {
        /* the analyze request reports real failures */
      }
      if (!stop) timer = setTimeout(tick, POLL_MS);
    };
    let timer = setTimeout(tick, 150);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [scanId, final]);

  // Advance one stage at a time, once the server has finished it and it has been readable.
  useEffect(() => {
    if (cursor >= STAGE_KEYS.length) {
      if (!final) return;
      setComplete(true);
      const t = setTimeout(() => finished.current(), COMPLETE_MS);
      return () => clearTimeout(t);
    }
    const s = server[cursor];
    if (!s || (s.status !== "done" && s.status !== "skipped")) return;
    const hold = final ? HOLD_FINAL_MS : s.status === "skipped" ? HOLD_SKIPPED_MS : HOLD_DONE_MS;
    const wait = Math.max(0, hold - (Date.now() - activeSince.current));
    const t = setTimeout(() => {
      activeSince.current = Date.now();
      setCursor((c) => c + 1);
    }, wait);
    return () => clearTimeout(t);
  }, [cursor, server, final]);

  const current = cursor < STAGE_KEYS.length ? STAGE_LABELS[STAGE_KEYS[cursor] as keyof typeof STAGE_LABELS] : null;

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-labelledby="verifying-title" data-testid="analysis-modal">
      <div className={styles.card}>
        <div className={styles.head}>
          <h2 id="verifying-title" className={styles.title}>{complete ? "Checks complete" : "Verifying your product"}</h2>
          <p className={styles.sub}>{complete ? "Preparing your result…" : "We're checking the details you provided against trusted references."}</p>
        </div>
        <ol className={styles.list}>
          {STAGE_KEYS.map((key, i) => {
            const s = server[i];
            const shown = i < cursor ? (s?.status === "skipped" ? "skipped" : "done") : i === cursor && !complete ? "active" : "pending";
            return (
              <li key={key} className={styles[shown]} data-stage={key} data-state={shown}>
                <span className={styles.icon} aria-hidden>
                  {shown === "done" ? <CheckIcon size={14} /> : shown === "active" ? <span className={styles.spinner} /> : shown === "skipped" ? "–" : <span className={styles.ring} />}
                </span>
                <span className={styles.label}>
                  {STAGE_LABELS[key]}
                  {i < cursor && s?.note && <span className={styles.note}>{s.note}</span>}
                </span>
                <span className="sr-only">{shown === "done" ? "complete" : shown === "active" ? "in progress" : shown === "skipped" ? "not available" : "upcoming"}</span>
              </li>
            );
          })}
        </ol>
        <p className="sr-only" aria-live="polite">{complete ? "Checks complete. Preparing your result." : current}</p>
      </div>
    </div>
  );
}
