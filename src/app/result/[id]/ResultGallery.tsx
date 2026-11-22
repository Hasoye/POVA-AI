"use client";
import { useRef, useState } from "react";
import styles from "./result.module.css";

/** Figma 62:566 image card: one photo at a time with dots. Every captured view is reachable (swipe, dots or arrows). */
export function ResultGallery({ scanId, images, labels }: { scanId: string; images: string[]; labels: string[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  function go(i: number) {
    const el = track.current;
    if (!el) return;
    el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
    setActive(i);
  }

  return (
    <figure className={styles.gallery} aria-roledescription="carousel" aria-label="Your product photos">
      <div
        ref={track}
        className={styles.slides}
        onScroll={(e) => setActive(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") go(Math.min(images.length - 1, active + 1));
          if (e.key === "ArrowLeft") go(Math.max(0, active - 1));
        }}
      >
        {images.map((img, i) => (
          <img key={img} src={`/api/scans/${scanId}/images/${img}`} alt={`Your photo ${i + 1}: ${labels[i] ?? "product view"}`} loading={i === 0 ? "eager" : "lazy"} />
        ))}
      </div>
      {images.length > 1 && (
        <figcaption className={styles.galleryFoot}>
          <span className={styles.viewName}>{labels[active] ?? "Photo"}</span>
          <span className={styles.dots}>
            {images.map((img, i) => (
              <button key={img} className={i === active ? styles.dotOn : undefined} onClick={() => go(i)} aria-label={`Show photo ${i + 1}: ${labels[i] ?? ""}`} aria-current={i === active} />
            ))}
          </span>
        </figcaption>
      )}
    </figure>
  );
}
