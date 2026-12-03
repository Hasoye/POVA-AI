import Link from "next/link";
import { Footer } from "@/components/Footer";
import { Nav } from "@/components/Nav";
import styles from "./page.module.css";

/*
 * Copy changes from Figma, required by the PRD (docs/figma-fidelity.md):
 *  - Step 1: no fixed "all sides" capture (PRD §7).
 *  - Step 2: NAFDAC data is not checked automatically (PRD §24).
 *  - Step 3: no binary "authentic or fake" promise (PRD §32, §59).
 * "How we are keeping Nigerians safe" is held back pending a product decision (testimonials).
 */
const STEPS = [
  { n: 1, title: ["Snap &", "upload"], text: "Scan the product. We'll guide you to capture the details we need.", icon: "/figma/screen-capture.svg" },
  { n: 2, title: ["Smart AI", "analysis"], text: "Our AI compares packaging design, labels, barcodes and other identifiers against trusted references.", icon: "/figma/ai-sparkle.svg" },
  { n: 3, title: ["Instant", "clarity"], text: "Get a clear, evidence-based result and what to do next.", icon: "/figma/list-bullets.svg" }
];

export default function Landing() {
  return (
    <>
      <Nav heroCta />
      <main>
        <section className={styles.hero}>
          <div className={styles.heroInner}>
            <span className={styles.badge}>
              <img src="/figma/flag-ng.png" width={24} height={17} alt="" />
              Nigeria&rsquo;s #1 originality checker
            </span>
            <h1 className={styles.headline}>
              You just bought it?
              <br />
              Now check if it&rsquo;s <em>original.</em>
            </h1>
            <Link href="/scan" className={styles.primary} data-testid="start-scan" data-hero-cta>
              Verify product
              <img src="/figma/arrow-right-white.svg" width={24} height={24} alt="" data-testid="start-scan-arrow" />
            </Link>
          </div>
          {/* Figma 24:748 "ORIGINAL" stamp: asset pending re-export (Figma MCP limit). */}
          <div className={styles.stampSlot} aria-hidden data-pending-asset="24:748" />
        </section>

        <section className={styles.how}>
          <h2 className={styles.h2}>How it works in<br />3 simple steps</h2>
          <div className={styles.steps}>
            {STEPS.map((s) => (
              <article key={s.n} className={styles.step}>
                <div>
                  <div className={styles.stepNum}>{s.n}</div>
                  <h3 className={styles.stepTitle}>{s.title[0]}<br />{s.title[1]}</h3>
                  <p className={styles.stepText}>{s.text}</p>
                </div>
                <img className={styles.stepIcon} src={s.icon} width={80} height={80} alt="" />
              </article>
            ))}
          </div>
        </section>

        <section className={styles.numbers}>
          <h2 className={styles.h2}><span className={styles.accent}>The numbers</span> of<br />everyday life</h2>
          <div className={styles.statGrid}>
            <div className={`${styles.stat} ${styles.statTall}`}>
              <p className={styles.statValue}>₦100 billion+</p>
              <p className={styles.statText}>Counterfeit and substandard products seized and destroyed across Nigeria by NAFDAC &amp; SON.</p>
            </div>
            <div className={styles.statCol}>
              <div className={styles.stat}>
                <p className={styles.statValue}>4,000+</p>
                <p className={styles.statText}>Illegal drug outlets sealed nationwide during enforcement drives.</p>
              </div>
              <div className={styles.stat}>
                <p className={styles.statValue}>20+</p>
                <p className={styles.statText}>States targeted in coordinated anti-counterfeit operations.</p>
                <span className={styles.squares} aria-hidden><span style={{ left: 0 }} /><span style={{ left: 91.2 }} /><span style={{ left: 216.29 }} /></span>
              </div>
            </div>
          </div>
          <div className={styles.dots} aria-hidden><span /><span /><span /></div>
        </section>
      </main>
      <Footer />
    </>
  );
}
