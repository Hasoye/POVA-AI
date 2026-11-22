"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { MenuIcon, CrossIcon } from "./Icons";
import { SignOutButton } from "./SignOutButton";
import styles from "./Nav.module.css";

/** Figma 50:81 (desktop) / 158:781 header + 159:1962 menu (mobile). */
export function Nav() {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const pathname = usePathname();
  const historyActive = pathname === "/history";
  useEffect(() => {
    fetch("/api/auth/session").then((r) => r.json()).then((s: { authenticated?: boolean }) => setSignedIn(!!s.authenticated)).catch(() => undefined);
  }, []);
  return (
    <header className={styles.nav}>
      <Link href="/" aria-label="P.O.V.A home" className={styles.logo} />
      <nav className={styles.links} aria-label="Main">
        {/* Play game and Contact are later flows; links are inert until those pages exist. */}
        <span aria-disabled="true">Play game</span>
        <span aria-disabled="true">Contact</span>
        {signedIn && <Link href="/history" data-testid="nav-history">My scans</Link>}
        {signedIn && <SignOutButton className={styles.linkButton} />}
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
            <span className={styles.menuLink} aria-disabled="true" data-testid="menu-link">Play game</span>
            <span className={styles.menuLink} aria-disabled="true" data-testid="menu-link">Contact</span>
            {signedIn && (
              <Link href="/history" className={styles.menuLink} aria-current={historyActive ? "page" : undefined} onClick={() => setOpen(false)} data-testid="menu-link">
                My scans
              </Link>
            )}
          </nav>
          {signedIn && (
            <div className={styles.menuAccount}>
              <SignOutButton className={`${styles.menuLink} ${styles.menuAccountLink}`} onDone={() => setOpen(false)} />
            </div>
          )}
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
