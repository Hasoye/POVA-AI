import Link from "next/link";
import { PendingButton } from "@/app/admin/PendingButton";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { relativeDay, requestCoverage } from "@/lib/admin/presentation";
import { setRequestGroupStatus } from "../../actions";
import { EmptyState, PageHeader, Section, StatusBadge } from "../../components";
import { Flash, type SP } from "../../Flash";
import { openRequestGroups } from "../../queries";
import styles from "../../admin.module.css";

/**
 * Product Requests (route /admin/requests): products customers want P.O.V.A to support.
 * Flow: user demand → add/source product → capture genuine reference → verify reference → scanning enabled.
 */
export default async function Requests({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const d = await asUser(staff.userId, async (tx) => ({ groups: await openRequestGroups(tx) }));
  // Unsupported first (they're the ones blocking customers), then by demand.
  const groups = [...d.groups].sort((a, b) => Number(!!a.match?.isSupported) - Number(!!b.match?.isSupported) || b.count - a.count);

  return (
    <>
      <PageHeader title="Product Requests" intro="Products customers want P.O.V.A to support." />
      <Flash sp={await searchParams} />
      <ol className={styles.flow} aria-label="How a request becomes a supported product">
        <li>Customer demand</li><li>Add or source the product</li><li>Capture a genuine reference</li><li>Verify the reference</li><li>Scanning enabled</li>
      </ol>
      <Section title="Open requests by product" testId="request-groups">
        {groups.length === 0 ? (
          <EmptyState title="No open product requests." testId="requests-empty" />
        ) : (
          <ul className={styles.rows}>
            {groups.map((g) => {
              const cov = requestCoverage(g.match ? { isSupported: g.match.isSupported, trustedRefs: g.match.trustedRefs } : null);
              const href = cov.action === "add_product" ? `/admin/catalogue?add=1&name=${encodeURIComponent(g.name)}` : `/admin/variants/${g.match?.variantId ?? ""}`;
              const cta = cov.action === "add_product" ? "Add to Products" : cov.action === "create_reference" ? "Create reference" : "Open product";
              return (
                <li key={g.key} className={styles.row} data-testid="request-group">
                  <div className={styles.rowMain}>
                    <p className={styles.rowTitle}>{g.match?.label ?? g.name}</p>
                    <p className={styles.muted}>
                      <strong>{g.count} {g.count === 1 ? "request" : "requests"}</strong> · last requested {relativeDay(g.latest)}{g.manufacturer ? ` · Manufacturer: ${g.manufacturer}` : ""}
                    </p>
                  </div>
                  <div className={styles.rowSide}>
                    <StatusBadge label={cov.label} tone={cov.tone} testId="request-coverage" />
                    {(cov.action === "add_product" && !staff.isAdmin) ? <span className={styles.hint}>Admin only</span>
                      : <Link href={href} className={styles.btnGhost}>{cta}</Link>}
                    <span className={styles.inline}>
                      <form action={setRequestGroupStatus}><input type="hidden" name="key" value={g.key} /><input type="hidden" name="status" value="actioned" />
                        <PendingButton className={styles.btnLink} data-testid="request-done">Done</PendingButton></form>
                      <form action={setRequestGroupStatus}><input type="hidden" name="key" value={g.key} /><input type="hidden" name="status" value="dismissed" />
                        <PendingButton className={styles.btnLink} data-testid="request-dismiss">Dismiss</PendingButton></form>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}
