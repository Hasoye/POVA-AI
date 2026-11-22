import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Footer } from "@/components/Footer";
import { Nav } from "@/components/Nav";
import { auth } from "@/lib/server/auth";
import { UUID_RE } from "@/lib/server/http";
import { getResult } from "@/lib/server/scans";
import { isDemoMode } from "@/lib/server/demo";
import { scanFlags } from "@/lib/server/user-actions";
import styles from "../../result/[id]/result.module.css";
import { ReportForm } from "./ReportForm";

export const metadata: Metadata = { title: "Report a product — P.O.V.A", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  if (isDemoMode()) notFound(); // reports aren't available for demo scans (nothing is persisted)
  const userId = await auth().currentUserId();
  const result = userId ? await getResult(userId, id) : null;
  if (!userId || !result) notFound();
  const { reported } = await scanFlags(userId, id);
  return (
    <>
      <Nav />
      <main className={styles.page}>
        <div className={styles.col}>
          <div className={styles.head}>
            <h1 className={styles.title}>Report this product</h1>
            <p className={styles.sub}>Tell us what concerned you. Your report helps us spot problems early.</p>
            {result.productName && <p className={styles.product}>{result.productName}</p>}
          </div>
          {reported ? (
            <p className={styles.notice} data-testid="report-done">You&rsquo;ve already reported this scan. Thank you — our team will review it.</p>
          ) : (
            <ReportForm scanId={id} />
          )}
          <Link href={`/result/${id}`} className={styles.textCenter}>Back to result</Link>
        </div>
      </main>
      <Footer />
    </>
  );
}
