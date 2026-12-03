import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { Nav } from "@/components/Nav";
import { ConfidenceChip, VerdictChip } from "@/components/Status";
import { auth } from "@/lib/server/auth";
import { getProfile } from "@/lib/server/profile";
import { isDemoMode } from "@/lib/server/demo";
import { listHistory } from "@/lib/server/user-actions";
import styles from "./history.module.css";

export const metadata: Metadata = { title: "My scans — P.O.V.A", robots: { index: false } };
export const dynamic = "force-dynamic";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-NG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * PRD §37 scan history: product, date/time, verdict, confidence, thumbnail, link to the full result.
 * Two-column card grid on desktop/tablet, one column on phones. Sign out lives in the site navigation.
 */
export default async function HistoryPage() {
  // Demo scans are never saved, so demo mode always shows the signed-out state (no DB, no fake history).
  const userId = isDemoMode() ? null : await auth().currentUserId();
  if (!userId) {
    return (
      <>
        <Nav />
        <main className={styles.page}>
          <div className={styles.emptyState}>
            <h1 className={styles.title}>My scans</h1>
            <p className={styles.sub}>Verify with a product scan to start saving your results.</p>
            <Link className={styles.cta} href="/scan">Scan a product</Link>
          </div>
        </main>
        <Footer />
      </>
    );
  }
  const [items, profile] = await Promise.all([listHistory(userId), getProfile(userId)]);
  return (
    <>
      {/* Signed in (checked above, on the server): the header shows My scans without asking again. */}
      <Nav signedIn />
      <main className={styles.page} data-testid="history-page">
        <div className={styles.wrap}>
          <header className={styles.header}>
            <div>
              <h1 className={styles.title}>My scans</h1>
              {profile && <p className={styles.sub}>Signed in as {profile.username}</p>}
            </div>
            <Link className={styles.cta} href="/scan" data-testid="history-verify-another">Verify another product</Link>
          </header>
          {items.length === 0 ? (
            <p className={styles.empty}>No scans yet.</p>
          ) : (
            <ul className={styles.grid} data-testid="history-grid">
              {items.map((i) => (
                <li key={i.scanId}>
                  <Link href={`/result/${i.scanId}`} className={styles.card} data-testid="history-item">
                    {i.thumbnailId
                      ? <img className={styles.thumb} src={`/api/scans/${i.scanId}/images/${i.thumbnailId}`} alt="" loading="lazy" />
                      : <span className={styles.thumb} aria-hidden />}
                    <span className={styles.body}>
                      <span className={styles.product}>{i.productName ?? "Product not identified"}</span>
                      <span className={styles.date}>{when(i.createdAt)}</span>
                      <span className={styles.chips}>
                        {i.verdict ? <VerdictChip verdict={i.verdict} /> : <span className={styles.pending}>Awaiting result</span>}
                        {i.confidence && <ConfidenceChip level={i.confidence as "high" | "moderate" | "low"} />}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}
