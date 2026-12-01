import { notFound } from "next/navigation";
import { PendingButton } from "@/app/admin/PendingButton";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { UUID_RE } from "@/lib/server/http";
import type { VerificationResult } from "@/lib/verification/types";
import { decideReview, resolveCluster, setRetentionHold } from "../../../actions";
import { Flash, type SP } from "../../../Flash";
import { CLUSTER_STATUS, CONFIDENCE_LABEL, label, REVIEW_STATUS, REVIEW_SUBJECT, status, VERDICT_LABEL } from "@/lib/admin/presentation";
import { StatusBadge, TechnicalDetails } from "../../../components";
import { Badge, fmt, imgUrl } from "../../../ui";
import Link from "next/link";
import styles from "../../../admin.module.css";

export default async function ReviewDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const staff = await requireStaff();
  const d = await asUser(staff.userId, async (tx) => {
    const [review] = await tx<{ id: string; subject_type: string; subject_id: string; reasons: string[]; status: string; created_at: Date }[]>`
      select id, subject_type, subject_id, reasons, status::text as status, created_at from public.admin_reviews where id = ${id}`;
    if (!review) return null;
    const decisions = await tx<{ decision: string; notes: string | null; created_at: Date; by: string | null }[]>`
      select d.decision, d.notes, d.created_at, p.username as by from public.review_decisions d left join public.profiles p on p.id = d.decided_by
      where d.review_id = ${id} order by d.created_at`;
    let scan = null, report = null, cluster = null;
    if (review.subject_type === "scan") {
      const [r] = await tx<{ verdict: string; confidence: string; rule_version: string; model_version: string | null; audit: VerificationResult["audit"]; created_at: Date }[]>`
        select verdict::text as verdict, confidence::text as confidence, rule_version, model_version, audit, created_at from public.verification_results where scan_id = ${review.subject_id}`;
      const images = await tx<{ storage_path: string; usable: boolean; quality_issues: string[] }[]>`select storage_path, usable, quality_issues from public.scan_images where scan_id = ${review.subject_id} and purged_at is null order by created_at`;
      const [hold] = await tx<{ retention_hold: boolean; retention_hold_reason: string | null }[]>`select retention_hold, retention_hold_reason from public.scans where id = ${review.subject_id}`;
      const runs = await tx<{ attempt: number; output_valid: boolean; error: string | null; model_version: string }[]>`select attempt, output_valid, error, model_version from public.ai_analysis_runs where scan_id = ${review.subject_id} order by created_at`;
      scan = { result: r ?? null, images, runs, hold: hold ?? null, scanId: review.subject_id };
    } else if (review.subject_type === "user_report") {
      const [r] = await tx<{ where_bought: string | null; general_location: string | null; purchase_date: Date | null; notes: string | null; status: string; scan_id: string | null }[]>`
        select where_bought, general_location, purchase_date, notes, status::text as status, scan_id from public.user_product_reports where id = ${review.subject_id}`;
      const images = await tx<{ storage_path: string }[]>`select storage_path from public.user_report_images where report_id = ${review.subject_id}`;
      const scanImages = r?.scan_id ? await tx<{ storage_path: string }[]>`select storage_path from public.scan_images where scan_id = ${r.scan_id} and usable and purged_at is null` : [];
      report = { report: r ?? null, images, scanImages };
    } else if (review.subject_type === "anomaly_cluster") {
      const [c] = await tx<{ id: string; signature: string; scan_count: number; independent_users: number; status: string }[]>`select id, signature, scan_count, independent_users, status from public.emerging_anomaly_clusters where id = ${review.subject_id}`;
      cluster = c ?? null;
    }
    return { review, decisions, scan, report, cluster };
  });
  if (!d) notFound();
  const { review } = d;
  return (
    <>
      <p className={styles.muted}><Link href={review.subject_type === "anomaly_cluster" ? "/admin/intelligence" : "/admin/reviews"} className={styles.textLink}>← {review.subject_type === "anomaly_cluster" ? "Intelligence" : "Scan Reviews"}</Link></p>
      <h1 className={styles.h1}>{label(REVIEW_SUBJECT, review.subject_type)}</h1>
      <Flash sp={await searchParams} />
      <div className={styles.inline}><StatusBadge {...status(REVIEW_STATUS, review.status)} /><span className={styles.muted}>Opened {fmt(review.created_at)}{review.reasons.length ? ` — ${review.reasons.join("; ")}` : ""}</span></div>

      {d.scan?.result && (
        <section className={styles.panel} data-testid="review-scan">
          <h2 className={styles.h2}>Verification result</h2>
          <div className={styles.inline}><StatusBadge {...status(VERDICT_LABEL, d.scan.result.verdict)} /><span className={styles.badge}>{label(CONFIDENCE_LABEL, d.scan.result.confidence)}</span>
            <span className={styles.muted}>Rule version {d.scan.result.rule_version} · {fmt(d.scan.result.created_at)}</span></div>
          <p className={styles.muted} style={{ marginTop: 10 }}>AI-proposed assessment: <strong>{d.scan.result.audit.aiProposedAssessment ?? "—"}</strong> · initial: <strong>{d.scan.result.audit.initialAssessment}</strong> · final: <strong>{d.scan.result.audit.finalAssessment}</strong></p>
          <div className={styles.thumbs} style={{ marginTop: 10 }}>{d.scan.images.map((i) => <img key={i.storage_path} src={imgUrl("scan-images", i.storage_path)} alt={i.usable ? "Scan photo" : `Unusable: ${i.quality_issues.join(", ")}`} style={{ opacity: i.usable ? 1 : 0.4 }} />)}</div>
          <h2 className={styles.h2} style={{ marginTop: 16 }}>Findings</h2>
          <table className={styles.table}><tbody>{d.scan.result.audit.findings.map((f, i) => <tr key={i}><td><Badge v={f.severity} /></td><td>{f.group}</td><td>{f.description}</td><td className={styles.muted}>{f.source}</td></tr>)}</tbody></table>
          <h2 className={styles.h2} style={{ marginTop: 16 }}>Conflicts</h2>
          <table className={styles.table}><tbody>{d.scan.result.audit.conflicts.map((c, i) => <tr key={i}><td><Badge v={c.resolution === "resolved" ? "verified" : "under_review"} /></td><td>{c.kind}</td><td>{c.description}</td><td className={styles.muted}>{c.resolvedBy ?? ""}</td></tr>)}</tbody></table>
          <h2 className={styles.h2} style={{ marginTop: 16 }}>Discarded evidence</h2>
          <table className={styles.table}><tbody>{d.scan.result.audit.discarded.map((x, i) => <tr key={i}><td>{x.item}</td><td className={styles.muted}>{x.reason}</td></tr>)}</tbody></table>
          <p className={styles.muted} style={{ marginTop: 12 }}>AI runs: {d.scan.runs.map((r) => `#${r.attempt} ${r.output_valid ? "valid" : `invalid (${r.error})`}`).join(", ") || "none"}</p>
          {d.scan.hold && (
            <form action={setRetentionHold} className={styles.inline} style={{ marginTop: 12 }} data-testid="retention-hold">
              <input type="hidden" name="scanId" value={d.scan.scanId} /><input type="hidden" name="reviewId" value={id} />
              <input type="hidden" name="hold" value={String(!d.scan.hold.retention_hold)} />
              {d.scan.hold.retention_hold
                ? <span className={styles.muted}>Photos on hold: {d.scan.hold.retention_hold_reason}</span>
                : <input name="reason" className={styles.input} placeholder="Reason to keep photos (investigation)" />}
              <PendingButton className={styles.btnGhost}>{d.scan.hold.retention_hold ? "Lift photo hold" : "Keep photos for investigation"}</PendingButton>
            </form>
          )}
          <TechnicalDetails summary="View technical details (full audit record)"><p className={styles.muted}>Model {d.scan.result.model_version ?? "—"}</p><pre className={styles.pre}>{JSON.stringify(d.scan.result.audit, null, 2)}</pre></TechnicalDetails>
        </section>
      )}

      {d.report?.report && (
        <section className={styles.panel} data-testid="review-report">
          <h2 className={styles.h2}>Customer report <Badge v={d.report.report.status} /></h2>
          <p className={styles.muted}>Unverified intelligence. Do not publicly accuse a seller based on a report alone.</p>
          <table className={styles.table}><tbody>
            <tr><td>Where bought</td><td>{d.report.report.where_bought ?? "—"}</td></tr>
            <tr><td>General location</td><td>{d.report.report.general_location ?? "—"}</td></tr>
            <tr><td>Purchase date</td><td>{d.report.report.purchase_date ? new Date(d.report.report.purchase_date).toISOString().slice(0, 10) : "—"}</td></tr>
            <tr><td>Notes</td><td>{d.report.report.notes ?? "—"}</td></tr>
          </tbody></table>
          <div className={styles.thumbs} style={{ marginTop: 10 }}>
            {d.report.images.map((i) => <img key={i.storage_path} src={imgUrl("report-images", i.storage_path)} alt="Report photo" />)}
            {d.report.scanImages.map((i) => <img key={i.storage_path} src={imgUrl("scan-images", i.storage_path)} alt="Scan photo" />)}
          </div>
        </section>
      )}

      {d.cluster && (
        <section className={styles.panel}>
          <h2 className={styles.h2}>Repeated scan anomaly <StatusBadge {...status(CLUSTER_STATUS, d.cluster.status)} /></h2>
          <p className={styles.muted}>{d.cluster.signature} — {d.cluster.independent_users} independent verified user(s), {d.cluster.scan_count} scan(s) in total.</p>
          {d.cluster.status === "pending_review" && <div className={styles.inline} style={{ marginTop: 10 }}>
            <form action={resolveCluster}><input type="hidden" name="id" value={d.cluster.id} /><input type="hidden" name="reviewId" value={id} /><input type="hidden" name="action" value="promote" /><PendingButton className={styles.btnGhost}>Promote to pattern (Under Review)</PendingButton></form>
            <form action={resolveCluster}><input type="hidden" name="id" value={d.cluster.id} /><input type="hidden" name="reviewId" value={id} /><input type="hidden" name="action" value="dismiss" /><PendingButton className={styles.btnGhost}>Dismiss</PendingButton></form></div>}
        </section>
      )}

      <section className={styles.panel}>
        <h2 className={styles.h2}>Decision</h2>
        {d.decisions.map((x, i) => <p key={i} className={styles.muted}>{fmt(x.created_at)} · {x.by ?? "staff"}: <strong>{x.decision.replace(/_/g, " ")}</strong>{x.notes ? ` — ${x.notes}` : ""}</p>)}
        {review.status !== "closed" && (
          <form action={decideReview} className={styles.formStack} style={{ marginTop: 10 }}>
            <input type="hidden" name="id" value={id} />
            <label className={styles.field}>Decision<select name="decision" className={styles.select} data-testid="decision">
              {review.subject_type === "scan" ? <><option value="result_upheld">Result upheld</option><option value="result_should_change">Result should change (fix references/rules)</option><option value="needs_more_evidence">Needs more evidence</option></>
                : <><option value="actioned">Actioned</option><option value="needs_more_evidence">Needs more evidence</option><option value="dismissed">Dismissed</option></>}
            </select></label>
            <label className={styles.field}>Notes<textarea name="notes" className={styles.textarea} /></label>
            <label className={styles.field}>After saving<select name="close" className={styles.select}><option value="true">Close the review</option><option value="false">Keep it open</option></select></label>
            <PendingButton className={styles.btn} data-testid="decide">Record decision</PendingButton>
          </form>
        )}
      </section>
    </>
  );
}
