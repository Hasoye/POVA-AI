"use client";
import styles from "./result.module.css";

/**
 * "Notify us about product" (Phase 35): a same-page shortcut to the existing "Notify us about this product" form —
 * no navigation, no reload, no request. Smooth scroll unless the person prefers reduced motion; focus moves to the
 * form's heading so keyboard and screen-reader users land there too. The form's own values are untouched.
 */
export function NotifyLink({ target }: { target: string }) {
  return (
    <a
      href={`#${target}`}
      className={styles.notifyLink}
      data-testid="notify-link"
      onClick={(e) => {
        const form = document.getElementById(target);
        if (!form) return; // no form on the page: the plain anchor does nothing harmful
        e.preventDefault();
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        form.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        const heading = form.querySelector<HTMLElement>("h2");
        heading?.setAttribute("tabindex", "-1");
        heading?.focus({ preventScroll: true });
      }}
    >
      Notify us about product
    </a>
  );
}
