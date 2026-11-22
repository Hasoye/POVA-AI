import Link from "next/link";
import { Footer } from "@/components/Footer";
import { CheckIcon, InfoIcon, QuestionIcon } from "@/components/Icons";
import { Nav } from "@/components/Nav";
import { ConfidenceChip } from "@/components/Status";
import styles from "./result.module.css";

/** Permanent P.O.V.A rule, stated on every demo result. */
export const DEMO_BARCODE_RULE = "A barcode identifies the claimed product; a barcode alone does not prove authenticity.";

/**
 * DEMO MODE result (DEMO_MODE=true only). No verification happened: photos were never stored, compared or analysed,
 * so this never says a product is genuine, original, fake or counterfeit, shows no percentage, and offers no
 * persistent actions (report / product request). Uses the normal result design language.
 */
export function DemoResult() {
  return (
    <>
      <Nav />
      <main className={styles.page} data-testid="result-page" data-verdict="unable_to_verify" data-demo="true">
        <header className={styles.head}>
          <h1 className={styles.title}>Demo verification result</h1>
          <p className={styles.sub}>You&apos;ve seen the P.O.V.A scan experience end to end. This demo doesn&apos;t check real products.</p>
        </header>
        <div className={styles.layout}>
          <section className={`${styles.hero} ${styles.hero_neutral}`} aria-labelledby="verdict-label" data-testid="result-hero">
            <span className={styles.heroIcon} aria-hidden><QuestionIcon size={28} /></span>
            <div className={styles.heroText}>
              <div className={styles.heroTop}>
                <h2 id="verdict-label" className={styles.verdict} data-testid="verdict">Unable to Verify</h2>
                <ConfidenceChip level="low" testId="confidence" />
              </div>
              <p className={styles.reason} data-testid="verdict-reason">
                This is a demo scan. Your photos were used only to demonstrate the P.O.V.A experience and were not compared against trusted product references.
              </p>
            </div>
          </section>

          <aside className={styles.media}>
            <p className={styles.notice} role="note" data-testid="demo-photos-note">
              <InfoIcon />Demo scan — your photos were not uploaded or saved, so there is nothing to show here.
            </p>
          </aside>

          <div className={styles.body}>
            <section className={styles.stack24} aria-labelledby="summary-title">
              <h2 id="summary-title" className={styles.h2}>Demo summary</h2>
              <div className={styles.summary}>
                <div className={styles.group}>
                  <h3 className={styles.groupTitle}>What this demo showed</h3>
                  <ul className={styles.list} data-testid="demo-checks">
                    <li><CheckIcon color="#6d28d9" />Packaging views captured</li>
                    <li><CheckIcon color="#6d28d9" />Product details capture demonstrated</li>
                    <li><CheckIcon color="#6d28d9" />Barcode capture demonstrated</li>
                  </ul>
                </div>
                <div className={styles.group}>
                  <h3 className={styles.groupTitle}>Not checked</h3>
                  <ul className={`${styles.list} ${styles.listMuted}`}>
                    <li><span className={styles.ring} aria-hidden />Comparison against trusted product references</li>
                    <li><span className={styles.ring} aria-hidden />Barcode and manufacturer records</li>
                    <li><span className={styles.ring} aria-hidden />Known risk patterns</li>
                  </ul>
                </div>
              </div>
            </section>

            <section className={styles.stack16} aria-labelledby="means-title">
              <h2 id="means-title" className={styles.h2}>What this means for you</h2>
              <p className={styles.means}><InfoIcon color="#6e6a6a" /><span>Connect the production verification backend to receive evidence-based product results.</span></p>
              <p className={styles.means} data-testid="demo-barcode-rule"><InfoIcon color="#6e6a6a" /><span>{DEMO_BARCODE_RULE}</span></p>
            </section>

            <div className={styles.actions}>
              <Link className={styles.primary} href="/scan" data-testid="demo-verify-another">Verify another product</Link>
            </div>
            <p className={styles.disclaimer}>Demo mode: reports and product requests are turned off because demo scans aren&apos;t saved.</p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
