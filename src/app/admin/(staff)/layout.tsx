import type { Metadata } from "next";
import { PendingButton } from "@/app/admin/PendingButton";
import type { ReactNode } from "react";
import { requireStaff } from "@/lib/server/admin";
import { adminSignOut } from "../actions";
import { AdminNav, type NavItem } from "../AdminNav";
import { DropGuard } from "../DropGuard";
import styles from "../admin.module.css";

export const metadata: Metadata = { title: "P.O.V.A admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Information architecture (routes unchanged; labels follow the operator's work):
 * Overview · Products · Trusted References · Scan Reviews · Product Requests · Intelligence — then (admins) Cost & profitability · Settings · Activity Log.
 */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const staff = await requireStaff();
  const primary: NavItem[] = [
    { href: "/admin", label: "Overview", match: ["/admin"] },
    { href: "/admin/catalogue", label: "Products", match: ["/admin/catalogue", "/admin/variants"] },
    { href: "/admin/references", label: "Trusted References", match: ["/admin/references"] },
    { href: "/admin/reviews", label: "Scan Reviews", match: ["/admin/reviews"] },
    { href: "/admin/requests", label: "Product Requests", match: ["/admin/requests"] },
    { href: "/admin/intelligence", label: "Intelligence", match: ["/admin/intelligence"] }
  ];
  const system: NavItem[] = staff.isAdmin
    ? [{ href: "/admin/costs", label: "Cost & profitability", match: ["/admin/costs"] },
       { href: "/admin/rules", label: "Settings", match: ["/admin/rules"] }, { href: "/admin/audit", label: "Activity Log", match: ["/admin/audit"] }]
    : [];
  return (
    <div className={styles.shell}>
      <aside className={styles.side}>
        <div className={styles.brand}><span className={styles.logo} aria-hidden />P.O.V.A <span className={styles.brandSub}>Admin</span></div>
        <AdminNav primary={primary} system={system} />
        <div className={styles.who}>
          <span data-testid="admin-who"><span className={styles.whoName}>{staff.email}</span><span className={styles.whoRole}>{staff.isAdmin ? "Admin" : "Reviewer"}</span></span>
          <form action={adminSignOut}><PendingButton className={styles.btnGhost}>Sign out</PendingButton></form>
        </div>
      </aside>
      <main className={styles.main} id="admin-main">{children}</main>
      <DropGuard />
    </div>
  );
}
