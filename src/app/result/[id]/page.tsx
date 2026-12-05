import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Footer } from "@/components/Footer";
import { AlertIcon, CheckIcon, CrossIcon, FlagIcon, InfoIcon, QuestionIcon, SearchOffIcon, ThumbDownIcon, ThumbUpIcon } from "@/components/Icons";
import { ConfidenceChip } from "@/components/Status";
import { Nav } from "@/components/Nav";
import { VERDICT_LABEL } from "@/components/verdicts";
import { auth } from "@/lib/server/auth";
import { UUID_RE } from "@/lib/server/http";
import { getResult, type ResultDto } from "@/lib/server/scans";
import { InspectionSummary } from "./InspectionSummary";
import { BARCODE_NOT_AVAILABLE, BARCODE_NOT_AVAILABLE_DETAIL } from "@/lib/verification/engine";
import { requestPrefill, scanFlags } from "@/lib/server/user-actions";
import { getAccountEmail } from "@/lib/server/profile";
import { RequestVerificationForm } from "@/components/RequestVerificationForm";
import { requestDraftOwner } from "@/lib/server/request-draft-owner";
import { NotifyLink } from "./NotifyLink";
import { isDemoMode } from "@/lib/server/demo";
import { DemoResult } from "./DemoResult";
import { ResultGallery } from "./ResultGallery";
import styles from "./result.module.css";

export const metadata: Metadata = { title: "Your result — P.O.V.A", robots: { index: false } };
export const dynamic = "force-dynamic";

/** PRD §59 user-facing labels. No percentages anywhere (PRD §33). */
const VERDICT = VERDICT_LABEL as Record<ResultDto["verdict"], { label: string; tone: "good" | "bad" | "review" | "neutral" }>;

/** PRD §36 next actions. */
const MEANS: Record<ResultDto["verdict"], string> = {
  verified_by_manufacturer: "The manufacturer's own verification confirmed this product. Keep your receipt and buy from trusted sellers.",
  strong_match: "No major concerns were found against the trusted references we have. Keep your receipt and buy from trusted sellers.",
  review_recommended: "Verify this product further before you buy or use it — for example with the seller, the manufacturer or a pharmacist.",
  major_mismatch: "Don't rely on, buy or use this product until it has been independently verified. This is not a legal finding against any seller.",
  unable_to_verify: "There wasn't enough reliable evidence to assess this product. This does not mean it is fake."
};

/**
 * Phase 37: shorter wording for the hero's one-line reason (presentation only — the stored result, its verdict and
 * the engine's messages are unchanged; anything not listed is shown as stored). Same meaning, fewer words.
 */
const SHORT_REASON: Record<string, string> = {
  "No major concerns were found against the trusted references available.": "No major concerns found against our trusted references.",
  "More verification is recommended before relying on the product.": "Check further before relying on this product.",
  "There is not enough reliable evidence to make an assessment.": "Not enough reliable evidence to assess this product.",
  "No differences were found in what we could inspect, but some details couldn't be established, so this result can't confirm the product.":
    "No differences found, but some details couldn't be checked, so this can't confirm the product."
};

const GROUP_LABEL: Record<string, string> = {
  identity: "Barcode", packaging: "Packaging", manufacturer: "Manufacturer", text: "Product details",
  production: "Batch/expiry", counterfeit_intelligence: "Known risk patterns"
};

const VERDICT_ICON = { good: CheckIcon, bad: CrossIcon, review: AlertIcon, neutral: QuestionIcon } as const;

/**
 * Result — Figma 62:566 (desktop) composition: photo card left, verdict + explanation right.
 * Figma 82:444 is used for layout only; its "Originality score 50%" is replaced by the PRD verdict + confidence.
 * Share, Download and Leave comment from the frame are out of scope (not in the MVP).
 */
export default async function ResultPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  // Demo mode: anonymous, non-persistent demo result — before auth(), getResult(), scanFlags() or any DB access.
  if (isDemoMode()) return <DemoResult />;
  const userId = await auth().currentUserId();
  if (!userId) {
    return (
      <>
        <Nav />
        <main className={styles.page}><div className={styles.head}>
          <h1 className={styles.title}>Verify to see your result</h1>
          <p className={styles.sub}>Results are only shown to the verified person who ran the scan.</p>
          <Link className={styles.primary} href="/scan">Scan a product</Link>
        </div></main>
        <Footer />
      </>
    );
  }
  // Independent owner-only reads, together (Phase 32: they used to run one after another). The account email is only
  // used on Product not found; reading it alongside costs no extra wait.
  const [r, flags, accountEmail] = await Promise.all([getResult(userId, id), scanFlags(userId, id), getAccountEmail(userId)]);
  if (!r) notFound();
  const needsReference = r.nextAction === "request_product_verification";

  if (needsReference) {
    // Product not in our trusted references yet: a dedicated "Product not found" page (not a verdict screen).
    const defaultEmail = accountEmail ?? "";
    // What the scan already read (stored extraction + the clearest photo), owner-only; no new AI call.
    const prefill = flags.requested ? undefined : await requestPrefill(userId, r.scanId);
    return (
      <>
        <Nav />
        <main className={`${styles.page} ${styles.notFoundPage}`} data-testid="result-page" data-verdict={r.verdict} data-view="product-not-found">
          <div className={styles.notFound}>
            <RequestVerificationForm scanId={r.scanId} alreadyRequested={flags.requested} defaultEmail={defaultEmail} prefill={prefill} draftOwner={requestDraftOwner(userId)} header={
              <header className={`${styles.head} ${styles.notFoundHead}`}>
                {/* One neutral status: icon, heading, one line — unregistered is not counterfeit. The shortcut to the
                    form below sits on the icon's line, right-aligned; the icon stays centred (Phase 35). This header is
                    only rendered together with the form, so the link never points at a missing form. */}
                <div className={styles.statusRow}>
                  <span className={styles.notFoundIcon} aria-hidden data-testid="not-found-icon"><SearchOffIcon size={36} color="#8c8c8c" /></span>
                  <NotifyLink target="notify-form" />
                </div>
                <h1 className={styles.title}>Product not found</h1>
                <p className={`${styles.sub} ${styles.notFoundBody}`} data-testid="not-fake-note">Not in our database yet. This doesn&rsquo;t mean it&rsquo;s fake.</p>
                {r.inspection && (
                  // What the scan still collected: useful to the person (and prefilled below), never a verdict.
                  <InspectionSummary inspection={r.inspection} title="What we could read from your photos" hideTitle />
                )}
              </header>
            } />
          </div>
        </main>
        <Footer />
      </>
    );
  }

  const v = VERDICT[r.verdict];
  const Icon = VERDICT_ICON[v.tone];
  const passed = r.checks.filter((c) => c.status === "pass");
  const differences = r.checks.filter((c) => c.status === "warn" || c.status === "fail");
  // A barcode P.O.V.A tried and failed to read is "Not available", not skipped. ("not captured" = results stored before 2026-11-22.)
  const isBarcodeUnavailable = (c: ResultDto["checks"][number]) =>
    c.group === "identity" && c.status === "not_checked" && (c.summary === BARCODE_NOT_AVAILABLE || c.summary === "Barcode — not captured");
  const notAvailable = r.checks.filter(isBarcodeUnavailable);
  const notChecked = r.checks.filter((c) => c.status === "not_checked" && !isBarcodeUnavailable(c));
  const updates = r.resolvedConflicts.filter((c) => c.kind === "version_mismatch_explained");
  const positive = r.verdict === "strong_match" || r.verdict === "verified_by_manufacturer";
  const checkedAt = new Date(r.checkedAt).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
  // One concise reason for the hero: the first sentence of the engine's message (the rest is covered below).
  const first = r.userMessage.split(/(?<=[.!?])\s+/)[0] ?? r.userMessage;
  const reason = SHORT_REASON[first] ?? first;
  const manufacturerVerified = r.verdict === "verified_by_manufacturer";

  return (
    <>
      <Nav />
      <main className={styles.page} data-testid="result-page" data-verdict={r.verdict}>
        <header className={styles.head}>
          <h1 className={styles.title}>AI verification result</h1>
          <p className={styles.sub}>Checked against trusted references and known risk patterns.</p>
        </header>

        <div className={styles.layout}>
          {/* Result at a glance: verdict (dominant) · confidence (separate chip) · one reason. First on every screen size. */}
          <section className={`${styles.hero} ${styles[`hero_${v.tone}`]} ${manufacturerVerified ? styles.hero_manufacturer : ""}`} aria-labelledby="verdict-label" data-testid="result-hero">
            <span className={styles.heroIcon} aria-hidden><Icon size={28} /></span>
            <div className={styles.heroText}>
              <div className={styles.heroTop}>
                <h2 id="verdict-label" className={styles.verdict} data-testid="verdict">{v.label}</h2>
                <ConfidenceChip level={r.confidence} testId="confidence" />
              </div>
              <p className={styles.reason} data-testid="verdict-reason">{reason}</p>
            </div>
          </section>

          <aside className={styles.media}>
            {r.imageIds.length > 0 ? (
              <ResultGallery scanId={r.scanId} images={r.imageIds} labels={r.imageLabels} />
            ) : r.photosDeleted ? (
              <p className={styles.notice} role="note">Your photos from this scan were deleted under our photo retention policy. The result and its evidence summary are kept.</p>
            ) : null}
            {r.productName && <p className={styles.product}>{r.productName}</p>}
          </aside>

          <div className={styles.body}>
            {r.safetyNotice && <p className={styles.notice} role="note"><InfoIcon />{r.safetyNotice}</p>}

            {r.inspection && <InspectionSummary inspection={r.inspection} />}

            {/* Phase 37: no separate "Verification summary" heading — the card's own headings ("What was verified" …) name it. */}
            <section aria-label="Verification summary" data-testid="verification-summary">
              <div className={styles.summary}>
                {passed.length > 0 && (
                  <div className={styles.group}>
                    <h3 className={styles.groupTitle}>What was verified</h3>
                    <ul className={styles.list}>{passed.map((c) => <li key={c.group}><CheckIcon color="#6d28d9" />{c.summary}</li>)}</ul>
                  </div>
                )}
                {updates.map((c, i) => (
                  <div className={styles.group} key={`u${i}`}>
                    <h3 className={styles.groupTitle}>Brand packaging update <span className={styles.badge}>New design</span></h3>
                    <p className={styles.para}>{c.description}. The manufacturer has more than one legitimate packaging design, so differences from an older or newer design were not counted against this product.</p>
                  </div>
                ))}
                {differences.length > 0 && (
                  <div className={styles.group}>
                    <h3 className={styles.groupTitle}>Differences detected</h3>
                    <ul className={styles.list}>
                      {differences.map((c) => (
                        <li key={c.group}><CrossIcon color="#d33e3f" />
                          <span>{c.summary}{c.details.map((d) => <span key={d} className={styles.detail}>{d}</span>)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {notAvailable.length > 0 && (
                  <div className={styles.group} data-testid="not-available">
                    <h3 className={styles.groupTitle}>Not available</h3>
                    <ul className={`${styles.list} ${styles.listMuted}`}>
                      {notAvailable.map((c) => (
                        <li key={c.group}><span className={styles.ring} aria-hidden />
                          <span>{BARCODE_NOT_AVAILABLE}<span className={styles.detail}>{BARCODE_NOT_AVAILABLE_DETAIL}</span></span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {notChecked.length > 0 && (
                  <div className={styles.group}>
                    <h3 className={styles.groupTitle}>Not checked</h3>
                    <ul className={`${styles.list} ${styles.listMuted}`}>
                      {notChecked.map((c) => <li key={c.group}><span className={styles.ring} aria-hidden />{GROUP_LABEL[c.group] ?? c.group}{c.details[0] ? ` — ${c.details[0]}` : ""}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </section>

            <p className={styles.aboutConfidence} data-testid="confidence-explainer">
              <InfoIcon size={16} color="#8c8c8c" />
              <span><strong>About confidence:</strong> it describes how complete and reliable the evidence was — not a probability that the product is genuine.</span>
            </p>

            <section className={styles.stack16} aria-labelledby="means-title">
              <h2 id="means-title" className={styles.h2}>What this means for you</h2>
              <p className={styles.means}>
                {positive ? <ThumbUpIcon /> : r.verdict === "major_mismatch" ? <ThumbDownIcon /> : <InfoIcon color="#6e6a6a" />}
                <span>{MEANS[r.verdict]}</span>
              </p>
            </section>

            <div className={styles.actions}>
              <Link className={styles.ghost} href={`/report/${r.scanId}`} data-testid="report-link">
                <FlagIcon />{flags.reported ? "You reported this product" : "Report this product"}
              </Link>
              <Link className={styles.primary} href="/scan">Verify another product</Link>
            </div>

            <div className={styles.stack16}>
              <div className={styles.meta}><span>Verification Id: {r.verificationId}</span><span>Date checked: {checkedAt}</span></div>
              <p className={styles.disclaimer}>P.O.V.A can make mistakes. It tells you what the available evidence supports and is not a guarantee. Check important information with the manufacturer or relevant authorities.</p>
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
