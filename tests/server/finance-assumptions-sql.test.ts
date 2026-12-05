import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Assumptions } from "@/lib/finance/assumptions";
import { inForceAt } from "@/lib/finance/versions";

/**
 * Phase 40A final remediation (R3): the database validates planning assumptions with public.finance_assumptions_valid
 * (migration 14). This test reads that function's key table from the migration and checks it is EXACTLY the zod schema:
 * same keys, same bounds, same integer and nullable fields. If either side changes alone, this fails.
 */
const sql = readFileSync("supabase/migrations/20261203000014_ai_cost_analytics.sql", "utf8");
const body = sql.slice(sql.indexOf("create or replace function public.finance_assumptions_valid"), sql.indexOf("revoke execute on function public.finance_assumptions_valid"));
const rows = [...body.matchAll(/\('([A-Za-z]+)', ([0-9.]+)(?:::numeric)?, ([0-9.]+)(?:::numeric)?, (true|false), (true|false)\)/g)]
  .map((m) => ({ key: m[1] as string, lo: Number(m[2]), hi: Number(m[3]), isInt: m[4] === "true", nullable: m[5] === "true" }));

type Prop = { type?: string; minimum?: number; maximum?: number; anyOf?: Prop[] };
const json = z.toJSONSchema(Assumptions) as { properties: Record<string, Prop>; required: string[]; additionalProperties?: boolean };

describe("database assumption validation mirrors the zod schema", () => {
  it("has the same 24 keys, all required, unknown keys rejected on both sides", () => {
    expect(rows).toHaveLength(24);
    expect(rows.map((r) => r.key).sort()).toEqual(Object.keys(json.properties).sort());
    expect([...json.required].sort()).toEqual(Object.keys(json.properties).sort());
    expect(json.additionalProperties).toBe(false);
    expect(body).toMatch(/key not in \(select k from spec\)/);
    expect(body).toMatch(/octet_length\(a::text\) > 8192/);
  });
  it("has the same bounds, integer fields and nullable fields", () => {
    for (const r of rows) {
      const p = json.properties[r.key] as Prop;
      const num = p.anyOf ? p.anyOf.find((x: Prop) => x.type === "number" || x.type === "integer") as Prop : p;
      const nullable = !!p.anyOf?.some((x: Prop) => x.type === "null");
      expect({ key: r.key, lo: num.minimum, hi: num.maximum, isInt: num.type === "integer", nullable })
        .toEqual({ key: r.key, lo: r.lo, hi: r.hi, isInt: r.isInt, nullable: r.nullable });
    }
  });
  it("zod rejects unknown keys (strict), like the database", () => {
    const seed = JSON.parse(sql.slice(sql.lastIndexOf("'{\"outputVatRate\""), sql.lastIndexOf("}'::jsonb") + 1).slice(1)) as Record<string, unknown>;
    expect(Assumptions.safeParse(seed).success).toBe(true);
    expect(Assumptions.safeParse({ ...seed, surpriseRate: 0.1 }).success).toBe(false);
    expect(Assumptions.safeParse({ ...seed, outputVatRate: "0.075" }).success).toBe(false);
    expect(Assumptions.safeParse({ ...seed, monthlyNewVerifiedAccounts: 2000.5 }).success).toBe(false);
    const missing = { ...seed };
    delete missing.citRate;
    expect(Assumptions.safeParse(missing).success).toBe(false);
  });
});

describe("one rule for the version in force (writer and dashboard)", () => {
  const v = (id: string, eff: string, created: string) => ({ id, eff: new Date(eff), created: new Date(created) });
  const pick = (rows: ReturnType<typeof v>[], at: string) => inForceAt(rows, new Date(at), (r) => r.eff, (r) => r.created)?.id ?? null;
  const rows: ReturnType<typeof v>[] = [v("a", "2026-12-03T10:00:00Z", "2026-12-03T10:00:00Z"), v("b", "2026-12-05T00:00:00Z", "2026-12-04T09:00:00Z"),
    v("c", "2026-12-05T00:00:00Z", "2026-12-04T12:00:00Z"), v("future", "2027-01-01T00:00:00Z", "2026-12-04T13:00:00Z")];
  it("picks the latest version that has taken effect, regardless of input order", () => {
    expect(pick(rows, "2026-12-04T00:00:00Z")).toBe("a");
    expect(pick([...rows].reverse(), "2026-12-04T00:00:00Z")).toBe("a");
    expect(pick(rows, "2026-12-31T00:00:00Z")).toBe("c");
  });
  it("same effective time: the one entered last wins (never an older one)", () => {
    const [, b, c] = rows as [ReturnType<typeof v>, ReturnType<typeof v>, ReturnType<typeof v>];
    expect(pick([c, b], "2026-12-06T00:00:00Z")).toBe("c");
    expect(pick([b, c], "2026-12-06T00:00:00Z")).toBe("c");
  });
  it("nothing in force before the first version", () => {
    expect(pick(rows, "2026-12-01T00:00:00Z")).toBeNull();
  });
});
