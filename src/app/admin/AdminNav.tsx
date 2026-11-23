"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./admin.module.css";

export type NavItem = { href: string; label: string; match: string[] };

/** Exactly one active item: the longest matching route prefix wins (detail pages belong to their section). */
export function activeHref(pathname: string, items: NavItem[]): string | null {
  let best: { href: string; len: number } | null = null;
  for (const item of items) {
    for (const m of item.match) {
      const hit = m === "/admin" ? pathname === "/admin" : pathname === m || pathname.startsWith(`${m}/`);
      if (hit && (!best || m.length > best.len)) best = { href: item.href, len: m.length };
    }
  }
  return best?.href ?? null;
}

export function AdminNav({ primary, system }: { primary: NavItem[]; system: NavItem[] }) {
  const pathname = usePathname() ?? "/admin";
  const active = activeHref(pathname, [...primary, ...system]);
  const link = (i: NavItem) => (
    <Link key={i.href} href={i.href} className={styles.navLink} aria-current={active === i.href ? "page" : undefined} data-testid="admin-nav-link">
      {i.label}
    </Link>
  );
  return (
    <nav className={styles.nav} aria-label="Admin">
      <div className={styles.navGroup}>{primary.map(link)}</div>
      {system.length > 0 && (
        <div className={styles.navGroup}>
          <p className={styles.navGroupLabel}>System</p>
          {system.map(link)}
        </div>
      )}
    </nav>
  );
}
