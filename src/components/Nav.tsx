"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import { MenuIcon, CrossIcon } from "./Icons";
import styles from "./Nav.module.css";

/**
 * Figma 50:81 (desktop) / 158:781 header + 159:1962 menu (mobile).
 * Phase 38: a page that has already confirmed the session on the server (My scans) passes `signedIn`, so the header
 * never depends on a second, separate session request to show "My scans" there; other pages still ask once.
 * The active page's link uses the same active state as Play game (desktop: brand purple; menu: marked).
 *
 * Phase 39: "Play game" and "Find vendor" are coming-soon items — visible with a "Soon" pill, but not links (no
 * navigation, no prefetch). The game itself is also switched off on the server (GAME_ENABLED; see game-flag.ts).
 * On the homepage (`heroCta`), once the hero's Verify button has scrolled away under the sticky header, a compact
 * "Verify now" appears next to the menu button on phones; it goes to the same place as the hero button.
 */
export function Nav({ signedIn: known, heroCta = false }: { signedIn?: boolean; heroCta?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(known ?? false);
  const pathname = usePathname();
  const historyActive = pathname === "/history";
  const headerRef = useRef<HTMLElement>(null);
  const compact = useCompactCta(heroCta, headerRef);
  useEffect(() => {
    if (known !== undefined) return; // the server already said
    let alive = true;
    fetch("/api/auth/session").then((r) => r.json()).then((s: { authenticated?: boolean }) => { if (alive) setSignedIn(!!s.authenticated); }).catch(() => undefined);
    return () => { alive = false; };
  }, [known]);
  return (
    <header className={styles.nav} ref={headerRef}>
      <Link href="/" aria-label="P.O.V.A home" className={styles.logo} />
      <nav className={styles.links} aria-label="Main">
        <Soon label="Play game" testId="nav-game" />
        <Soon label="Find vendor" testId="nav-vendor" />
        {/* Contact is a later flow; it stays inert until its page exists. */}
        <span aria-disabled="true">Contact</span>
        {signedIn && <Link href="/history" aria-current={historyActive ? "page" : undefined} data-testid="nav-history">My scans</Link>}
      </nav>
      <Link href="/scan" className={styles.cta}>
        Try it for free
        <img src="/figma/arrow-right-purple.svg" width={32} height={32} alt="" />
      </Link>
      {heroCta && (
        // Same destination as the hero button. Hidden (and out of the tab order) while the hero button is visible.
        <Link href="/scan" prefetch={false} className={styles.compactCta} data-visible={compact} aria-hidden={!compact}
          tabIndex={compact ? undefined : -1} data-testid="nav-compact-cta">
          Verify now
        </Link>
      )}
      <button className={styles.menuButton} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls="mobile-menu" onClick={() => setOpen(!open)}>
        {open ? <CrossIcon size={24} color="#6e6a6a" /> : <MenuIcon />}
      </button>
      {open && (
        <div className={styles.menu} id="mobile-menu" data-testid="mobile-menu">
          {/* One navigation group: same type, colour, spacing and tap target as the desktop links. */}
          <nav className={styles.menuGroup} aria-label="Main">
            <Soon label="Play game" testId="menu-link" menu />
            <Soon label="Find vendor" testId="menu-link" menu />
            <span className={styles.menuLink} aria-disabled="true" data-testid="menu-link">Contact</span>
            {signedIn && (
              <Link href="/history" className={styles.menuLink} aria-current={historyActive ? "page" : undefined} onClick={() => setOpen(false)} data-testid="menu-link">
                My scans
              </Link>
            )}
          </nav>
          {/* Same CTA as desktop (.cta), adapted to full width. */}
          <Link href="/scan" className={`${styles.cta} ${styles.menuCta}`} onClick={() => setOpen(false)} data-testid="menu-cta">
            Try it for free
            <img src="/figma/arrow-right-purple.svg" width={32} height={32} alt="" />
          </Link>
        </div>
      )}
    </header>
  );
}

/** A coming-soon navigation item: readable label + "Soon" pill at its top-right corner; disabled, not a link. */
function Soon({ label, testId, menu = false }: { label: string; testId: string; menu?: boolean }) {
  return (
    <span role="link" aria-disabled="true" className={menu ? styles.menuLink : styles.soonItem} data-testid={testId} data-soon="true">
      <span className={menu ? styles.menuLabel : undefined}>
        {label}
        <span className={styles.soon} aria-hidden data-testid="soon-pill">Soon</span>
      </span>
      <span className="sr-only"> (coming soon)</span>
    </span>
  );
}

/**
 * True once the homepage hero's Verify button (marked data-hero-cta) has gone up out of view behind the sticky
 * header. An IntersectionObserver whose top edge is moved down by the header's height does the work — no scroll
 * handlers. It only switches when the button crosses that edge, so there is no flicker; a button still below the
 * fold (very short screens) does not count as "scrolled past". Re-measured when the header's height changes.
 */
function useCompactCta(enabled: boolean, headerRef: RefObject<HTMLElement | null>): boolean {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const target = document.querySelector<HTMLElement>("[data-hero-cta]");
    const header = headerRef.current;
    if (!target || !header || typeof IntersectionObserver === "undefined") return;
    let io: IntersectionObserver | null = null;
    let height = -1;
    const observe = () => {
      const h = Math.round(header.getBoundingClientRect().height);
      if (h === height && io) return;
      height = h;
      io?.disconnect();
      io = new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        if (!e) return;
        const top = e.rootBounds?.top ?? height;
        setShow(!e.isIntersecting && e.boundingClientRect.bottom <= top + 1);
      }, { rootMargin: `-${h}px 0px 0px 0px`, threshold: 0 });
      io.observe(target);
    };
    observe();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(observe);
    ro?.observe(header);
    return () => { io?.disconnect(); ro?.disconnect(); };
  }, [enabled, headerRef]);
  return show;
}
