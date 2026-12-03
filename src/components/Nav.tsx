"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { MenuIcon, CrossIcon } from "./Icons";
import styles from "./Nav.module.css";

/**
 * Figma 50:81 (desktop) / 158:781 header + 159:1962 menu (mobile).
 * Phase 38: a page that has already confirmed the session on the server (My scans) passes `signedIn`, so the header
 * never depends on a second, separate session request to show "My scans" there; other pages still ask once.
 * The active page's link uses the same active state as Play game (desktop: brand purple; menu: marked).
 */
export function Nav({ signedIn: known }: { signedIn?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(known ?? false);
  const pathname = usePathname();
  const historyActive = pathname === "/history";
  const gameActive = pathname === "/game";
  useEffect(() => {
    if (known !== undefined) return; // the server already said
    let alive = true;
    fetch("/api/auth/session").then((r) => r.json()).then((s: { authenticated?: boolean }) => { if (alive) setSignedIn(!!s.authenticated); }).catch(() => undefined);
    return () => { alive = false; };
  }, [known]);
  return (
    <header className={styles.nav}>
      <Link href="/" aria-label="P.O.V.A home" className={styles.logo} />
      <nav className={styles.links} aria-label="Main">
        {/* Contact is a later flow; it stays inert until its page exists. */}
        <Link href="/game" aria-current={gameActive ? "page" : undefined} data-testid="nav-game">Play game</Link>
        <span aria-disabled="true">Contact</span>
        {signedIn && <Link href="/history" aria-current={historyActive ? "page" : undefined} data-testid="nav-history">My scans</Link>}
      </nav>
      <Link href="/scan" className={styles.cta}>
        Try it for free
        <img src="/figma/arrow-right-purple.svg" width={32} height={32} alt="" />
      </Link>
      <button className={styles.menuButton} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls="mobile-menu" onClick={() => setOpen(!open)}>
        {open ? <CrossIcon size={24} color="#6e6a6a" /> : <MenuIcon />}
      </button>
      {open && (
        <div className={styles.menu} id="mobile-menu" data-testid="mobile-menu">
          {/* One navigation group: same type, colour, spacing and tap target as the desktop links. */}
          <nav className={styles.menuGroup} aria-label="Main">
            <Link href="/game" className={styles.menuLink} aria-current={gameActive ? "page" : undefined} onClick={() => setOpen(false)} data-testid="menu-link">
              Play game
            </Link>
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
