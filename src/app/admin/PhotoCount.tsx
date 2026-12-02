"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./admin.module.css";

/**
 * Live photo count for the photo slots in the same fieldset (Phase 34): updates the moment a photo is added, removed
 * or a saved photo is marked for removal — no reload. Counts uploaded photos and saved photos that are kept.
 */
export function PhotoCount({ max, label = "photos" }: { max?: number; label?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const scope = ref.current?.closest("fieldset");
    if (!scope) return;
    const count = () => setN(Array.from(scope.querySelectorAll<HTMLElement>("[data-upload-slot]"))
      .filter((el) => el.dataset.state === "done" || (el.dataset.state === "empty" && el.dataset.existing === "true")).length);
    count();
    const later = () => requestAnimationFrame(count);
    scope.addEventListener("pova-photo-change", later);
    return () => scope.removeEventListener("pova-photo-change", later);
  }, []);
  return (
    <span ref={ref} className={styles.photoCount} aria-live="polite" data-testid="photo-count" data-count={n}>
      {max ? `${n} of ${max} ${label} added · ${Math.max(0, max - n)} left` : `${n} ${n === 1 ? label.replace(/s$/, "") : label} added`}
    </span>
  );
}
