import "server-only";
import { db, type Tx } from "@/lib/server/db";
import { requestKey, type AuditLookups, type AuditRow } from "@/lib/admin/presentation";

/** Read-only queries shared by admin pages (all run under the staff user's RLS via the given tx). */

export interface RequestGroup {
  key: string; name: string; manufacturer: string | null; count: number; latest: Date;
  ids: string[]; statuses: string[];
  match: { variantId: string; label: string; isSupported: boolean; trustedRefs: number } | null;
}

/**
 * Open product requests grouped by product (normalised name), most requested first.
 * Matched to an existing product when a request carries the identified variant, or its name equals a catalogue product name.
 */
export async function openRequestGroups(tx: Tx): Promise<RequestGroup[]> {
  const rows = await tx<{ id: string; product_name: string | null; manufacturer_name: string | null; variant_id: string | null; status: string; created_at: Date }[]>`
    select id, product_name, manufacturer_name, variant_id, status::text as status, created_at
    from public.product_verification_requests where status in ('unverified', 'under_review') order by created_at desc limit 1000`;
  const variants = await tx<{ id: string; label: string; brand_name: string; name_only: string; is_supported: boolean; trusted: number }[]>`
    select v.id, p.brand || ' ' || p.name || ' · ' || v.net_content as label, p.brand || ' ' || p.name as brand_name, p.name as name_only, v.is_supported,
      (select count(*)::int from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
        where pv.variant_id = v.id and r.status = 'verified') as trusted
    from public.product_variants v join public.products p on p.id = v.product_id`;
  const byId = new Map(variants.map((v) => [v.id, v]));
  const byName = new Map<string, (typeof variants)[number]>();
  for (const v of variants) for (const k of [requestKey(v.brand_name), requestKey(v.name_only)]) if (!byName.has(k)) byName.set(k, v);

  const groups = new Map<string, RequestGroup>();
  for (const r of rows) {
    const name = r.product_name?.trim() || (r.variant_id ? byId.get(r.variant_id)?.label : null) || "Unnamed product";
    const key = r.variant_id ? `v:${r.variant_id}` : `n:${requestKey(name)}`;
    const g = groups.get(key) ?? { key, name, manufacturer: null, count: 0, latest: r.created_at, ids: [], statuses: [], match: null };
    g.count++; g.ids.push(r.id); g.statuses.push(r.status);
    if (r.created_at > g.latest) g.latest = r.created_at;
    g.manufacturer ??= r.manufacturer_name?.trim() || null;
    const v = (r.variant_id && byId.get(r.variant_id)) || byName.get(requestKey(name));
    if (v && !g.match) g.match = { variantId: v.id, label: v.label, isSupported: v.is_supported, trustedRefs: v.trusted };
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.latest.getTime() - a.latest.getTime());
}

export interface ActivityData { rows: (AuditRow & { id: number; object_id: string | null; created_at: Date })[]; look: AuditLookups; names: Map<string, string> }

/** Audit rows plus the lookups needed to describe them in plain language. Admin-only (audit_logs RLS). */
export async function activity(tx: Tx, limit: number, type?: string | null): Promise<ActivityData> {
  // Phase 33: the four reads are independent — issued together (pipelined) instead of one after another.
  const [rows, productRows, variantRows, versionRows] = await Promise.all([
    tx<(AuditRow & { id: number; object_id: string | null; created_at: Date })[]>`
    select a.id, a.actor_id::text as actor, a.actor_role, a.action, a.object_type, a.object_id, a.before_state, a.after_state, a.created_at
    from public.audit_logs a where (${type ?? null}::text is null or a.object_type = ${type ?? null}) order by a.id desc limit ${limit}`,
    tx<{ id: string; label: string }[]>`select id::text as id, brand || ' ' || name as label from public.products`,
    tx<{ id: string; label: string }[]>`
    select v.id::text as id, p.brand || ' ' || p.name || ' · ' || v.net_content as label from public.product_variants v join public.products p on p.id = v.product_id`,
    tx<{ id: string; label: string }[]>`
    select pv.id::text as id, p.brand || ' ' || p.name || ' · ' || v.net_content || ' · ' || pv.label as label
    from public.packaging_versions pv join public.product_variants v on v.id = pv.variant_id join public.products p on p.id = v.product_id`
  ]);
  const products = new Map(productRows.map((r) => [r.id, r.label]));
  const variants = new Map(variantRows.map((r) => [r.id, r.label]));
  const versions = new Map(versionRows.map((r) => [r.id, r.label]));
  // Staff identities (emails live in the auth schema, not readable by the session role) resolved server-side.
  const ids = [...new Set(rows.map((r) => r.actor).filter((x): x is string => !!x))];
  const names = new Map((ids.length ? await db()<{ id: string; label: string }[]>`
    select u.id::text as id, coalesce(p.username, u.email) as label from auth.users u left join public.profiles p on p.id = u.id where u.id = any(${ids}::uuid[])` : []).map((r) => [r.id, r.label]));
  return { rows, look: { products, variants, versions }, names };
}
