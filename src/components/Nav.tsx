"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { MenuIcon, CrossIcon } from "./Icons";
import { SignOutButton } from "./SignOutButton";
import styles from "./Nav.module.css";

/** Figma 50:81 (desktop) / 158:781 header + 159:1962 menu (mobile). */
export function Nav() {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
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
      <button className={styles.menuButton} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <CrossIcon size={24} color="#6e6a6a" /> : <MenuIcon />}
      </button>
      {open && (
        <div className={styles.menu}>
          <span aria-disabled="true">Play game</span>
          <span aria-disabled="true">Contact</span>
          {signedIn && <Link href="/history" onClick={() => setOpen(false)}>My scans</Link>}
          {signedIn && <SignOutButton className={styles.linkButton} onDone={() => setOpen(false)} />}
          <Link href="/scan" className={styles.cta} onClick={() => setOpen(false)}>
            Try it for free
            <img src="/figma/arrow-right-purple.svg" width={32} height={32} alt="" />
          </Link>
        </div>
      )}
    </header>
  );
}
