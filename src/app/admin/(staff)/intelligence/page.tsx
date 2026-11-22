import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { createPattern, resolveCluster, setPatternStatus } from "../../actions";
import { Flash, type SP } from "../../Flash";
import { Badge, fmt } from "../../ui";
import styles from "../../admin.module.css";

/** Counterfeit Intelligence (PRD §18–§21, §44). Only Corroborated/Confirmed patterns can affect verdicts. */
export default async function Intelligence({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const d = await asUser(staff.userId, async (tx) => ({
    patterns: await tx<{ id: string; title: string; description: string; status: string; product: string; status_changed_at: Date; sources: number; reposts: number }[]>`
      select cp.id, cp.title, cp.description, cp.status::text as status, p.brand || ' ' || p.name || ' · ' || v.net_content as product, cp.status_changed_at,
        (select count(*)::int from public.counterfeit_reports r where r.pattern_id = cp.id) as sources,
        (select count(*)::int from public.counterfeit_reports r join public.public_intelligence_sources s on s.id = r.public_source_id where r.pattern_id = cp.id and s.original_source_id is not null) as reposts
      from public.counterfeit_patterns cp join public.product_variants v on v.id = cp.variant_id join public.products p on p.id = v.product_id
      order by cp.status_changed_at desc`,
    clusters: await tx<{ id: string; signature: string; scan_count: number; independent_users: number; status: string; product: string; last_seen_at: Date }[]>`
      select c.id, c.signature, c.scan_count, c.independent_users, c.status, p.brand || ' ' || p.name || ' · ' || v.net_content as product, c.last_seen_at
      from public.emerging_anomaly_clusters c join public.product_variants v on v.id = c.variant_id join public.products p on p.id = v.product_id
      order by (c.status = 'pending_review') desc, c.independent_users desc, c.scan_count desc`,
    variants: await tx<{ id: string; label: string }[]>`select v.id, p.brand || ' ' || p.name || ' · ' || v.net_content as label from public.product_variants v join public.products p on p.id = v.product_id order by 2`,
    sources: await tx<{ id: string; url: string }[]>`select id, url from public.public_intelligence_sources where original_source_id is null order by captured_at desc limit 50`
  }));
  return (
    <>
      <h1 className={styles.h1}>Counterfeit Intelligence</h1>
      <Flash sp={await searchParams} />
      <section className={styles.panel}>
        <h2 className={styles.h2}>Patterns</h2>
        <p className={styles.muted}>Reported and Under Review patterns may prompt deeper analysis but never produce a Major Mismatch on their own. Reposts are not independent evidence.</p>
        <table className={styles.table}><thead><tr><th>Pattern</th><th>Product</th><th>Evidence</th><th>Status</th><th>Change status</th></tr></thead>
          <tbody>{d.patterns.map((p) => (
            <tr key={p.id} data-testid="pattern-row">
              <td><strong>{p.title}</strong><br /><span className={styles.muted}>{p.description}</span></td><td>{p.product}</td>
              <td className={styles.muted}>{p.sources} source(s){p.reposts ? `, ${p.reposts} repost(s)` : ""}</td>
              <td><Badge v={p.status} /><br /><span className={styles.muted}>{fmt(p.status_changed_at)}</span></td>
              <td><form action={setPatternStatus} className={styles.formStack}><input type="hidden" name="id" value={p.id} />
                <select name="to" className={styles.select} defaultValue="under_review">{["under_review", "corroborated", "confirmed", "rejected"].map((s) => <option key={s}>{s}</option>)}</select>
                <input name="note" className={styles.input} placeholder="Evidence / reason" /><button className={styles.btnGhost} data-testid="pattern-status">Apply</button></form></td>
            </tr>))}</tbody></table>
        <h2 className={styles.h2} style={{ marginTop: 20 }}>Record a pattern or public signal</h2>
        <form action={createPattern} className={styles.form}>
          <label className={styles.field}>Product<select name="variantId" className={styles.select} required>{d.variants.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
          <label className={styles.field}>Title<input name="title" className={styles.input} required data-testid="pattern-title" /></label>
          <label className={styles.field}>What distinguishes it<input name="description" className={styles.input} required data-testid="pattern-description" /></label>
          <label className={styles.field}>Source URL (optional)<input name="sourceUrl" type="url" className={styles.input} /></label>
          <label className={styles.field}>Platform<input name="platform" className={styles.input} placeholder="X, Instagram, news…" /></label>
          <label className={styles.field}>Repost of<select name="originalSourceId" className={styles.select}><option value="">Original source</option>{d.sources.map((s) => <option key={s.id} value={s.id}>{s.url.slice(0, 60)}</option>)}</select></label>
          <button className={styles.btn} data-testid="pattern-add">Record as Reported</button>
        </form>
      </section>
      <section className={styles.panel}>
        <h2 className={styles.h2}>Emerging anomaly clusters</h2>
        <p className={styles.muted}>Repeated unexplained differences in user scans. A cluster is queued for review automatically at 5 independent verified users (repeat scans by one person count once), but you can investigate, promote or dismiss it at any time. Promotion creates a pattern Under Review, never Confirmed.</p>
        <table className={styles.table}><thead><tr><th>Product</th><th>Difference</th><th>Independent users</th><th>Scans</th><th>Last seen</th><th>Status</th><th /></tr></thead>
          <tbody>{d.clusters.map((c) => (
            <tr key={c.id}><td>{c.product}</td><td>{c.signature}</td><td>{c.independent_users}</td><td>{c.scan_count}</td><td>{fmt(c.last_seen_at)}</td><td><Badge v={c.status} /></td>
              <td>{c.status === "pending_review" && <div className={styles.inline}>
                <form action={resolveCluster}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="action" value="promote" /><button className={styles.btnGhost}>Promote to pattern</button></form>
                <form action={resolveCluster}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="action" value="dismiss" /><button className={styles.btnGhost}>Dismiss</button></form></div>}</td></tr>))}</tbody></table>
      </section>
    </>
  );
}
