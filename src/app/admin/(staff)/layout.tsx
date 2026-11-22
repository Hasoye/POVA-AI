import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { requireStaff } from "@/lib/server/admin";
import { adminSignOut } from "../actions";
import styles from "../admin.module.css";

export const metadata: Metadata = { title: "P.O.V.A admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function StaffLayout({ children }: { children: ReactNode }) {
  const staff = await requireStaff();
  const links: [string, string, boolean][] = [
    ["/admin", "Overview", true],
    ["/admin/reviews", "Review queue", true],
    ["/admin/catalogue", "Catalogue", true],
    ["/admin/references", "References", true],
    ["/admin/intelligence", "Counterfeit Intelligence", true],
    ["/admin/requests", "Verification requests", true],
    ["/admin/rules", "Verification rules", staff.isAdmin],
    ["/admin/audit", "Audit log", staff.isAdmin]
  ];
  return (
    <div className={styles.shell}>
      <aside className={styles.side}>
        <div className={styles.brand}><span className={styles.logo} aria-hidden />Admin</div>
        {links.filter((l) => l[2]).map(([href, label]) => <Link key={href} href={href} className={styles.navLink}>{label}</Link>)}
        <div className={styles.who}>
          <span data-testid="admin-who">{staff.email} · {staff.isAdmin ? "Admin" : "Reviewer"}</span>
          <form action={adminSignOut}><button className={styles.btnGhost}>Sign out</button></form>
        </div>
      </aside>
      <main className={styles.main}>{children}</main>
    </div>
  );
}
