import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BOOTSTRAP_AUDIT_TABLES, bootstrapAuditTargetProblems, clearBootstrapAudit } from "../../scripts/lib/bootstrap-audit";
import { ReferenceFields } from "@/app/admin/ReferenceFields";
import { UploadForm } from "@/app/admin/UploadForm";

vi.mock("@/app/admin/actions", () => ({ reviewReference: async () => undefined, deleteProduct: async () => undefined }));

const read = (p: string) => readFileSync(p, "utf8");
const form = (children: ReturnType<typeof createElement>) => renderToString(createElement(UploadForm, { action: async () => undefined, children }));

describe("Edit product", () => {
  const page = read("src/app/admin/(staff)/variants/[id]/page.tsx");
  it("the product page offers Edit product (admin) which opens the edit form", () => {
    expect(page).toMatch(/\{staff\.isAdmin && !editing && <Link href=\{`\$\{back\}\?edit=1`\} className=\{styles\.btn\} data-testid="edit-product">Edit product<\/Link>\}/);
    expect(page).toMatch(/const editing = staff\.isAdmin && sp\.edit === "1";/);
    expect(page).toMatch(/\{editing && <EditProduct variantId=\{id\} v=\{v\} r=\{currentRefs\[0\]\} fix=\{fix\} \/>\}/);
  });
  it("product fields are prefilled with the current values", () => {
    expect(page).toMatch(/<ProductNameFields defaultName=\{val\("productName", `\$\{v\.brand\} \$\{v\.product\} \$\{v\.net_content\}`\)\} defaultBrand=\{val\("brand", v\.brand\)\} defaultSize=\{val\("size", v\.net_content\)\}/);
    expect(page).toMatch(/name="category"[^>]*defaultValue=\{v\.category\}/);
    expect(page).toMatch(/name="manufacturer"[^>]*defaultValue=\{val\("manufacturer", v\.manufacturer\)\}/);
    expect(page).toMatch(/name="market"[^>]*defaultValue=\{v\.region \?\? ""\}/);
  });
  it("reference fields are prefilled, current photos are shown and kept, and Front/Back aren't re-required when present", () => {
    const html = form(createElement(ReferenceFields, { idPrefix: "edit-", defaults: {
      batchLot: "NV2611", manufacturedOn: "2026-01-10", expiresOn: "2028-01-31", sourceName: "Shoprite Lekki", sourceType: "internal_verified",
      photos: { front: "/f.jpg", back: "/b.jpg", seal_cap: "/s.jpg" }, proof: "/p.jpg"
    } }));
    expect(html).toMatch(/name="batchLot" value="NV2611"/);
    expect(html).toMatch(/name="manufacturedOn" value="2026-01-10"/);
    expect(html).toMatch(/name="expiresOn" value="2028-01-31"/);
    expect(html).toMatch(/name="sourceName" value="Shoprite Lekki"/);
    expect(html).toMatch(/<option value="internal_verified" selected="">/);
    for (const v of ["front", "back", "seal_cap"]) expect(html).toContain(`data-testid="edit-ref-photo-${v}-current"`);
    expect(html).toContain('data-testid="edit-ref-provenance-current"');
    expect(html).not.toMatch(/data-required/); // Front and Back already attached → nothing must be re-uploaded
    expect(html).toMatch(/<details class="[^"]*" open="">/); // optional photos open when one exists
    expect(html).toContain('aria-label="Replace Front photo"');
    // A missing optional view (e.g. Barcode) can be added; nothing is pre-uploaded.
    expect(html).toContain('aria-label="Barcode photo"');
  });
  it("without current photos, Front and Back are required exactly as when adding", () => {
    const html = form(createElement(ReferenceFields));
    expect([...html.matchAll(/data-upload-slot="([a-z_]+)"[^>]*data-required="true"/g)].map((m) => m[1])).toEqual(["upload_front", "upload_back"]);
  });
});

describe("reference card: no Archive control", () => {
  it("a trusted reference shows no review controls at all", async () => {
    const { ReviewControls } = await import("@/app/admin/ReviewControls");
    expect(renderToString(createElement(ReviewControls, { id: "x", back: "/admin", status: "verified" }))).toBe("");
  });
  it("a pending reference keeps Verify (and a simple Reject) but no Archive dropdown / Apply", async () => {
    const { ReviewControls } = await import("@/app/admin/ReviewControls");
    const html = renderToString(createElement(ReviewControls, { id: "x", back: "/admin", status: "pending" }));
    expect(html).toContain("Verify as trusted");
    expect(html).not.toMatch(/Archive|>Apply<|<select name="to"/);
    expect(read("src/app/admin/ReviewControls.tsx")).not.toMatch(/value="archived"/);
  });
});

describe("Products table", () => {
  const page = read("src/app/admin/(staff)/catalogue/page.tsx");
  it("has the simple columns, including scan availability", () => {
    expect(page).toMatch(/<th>Product<\/th><th>Manufacturer<\/th><th>Market<\/th><th>Trusted reference<\/th><th>Scanning<\/th><th>Status<\/th><th><span className=\{styles\.srOnly\}>Actions<\/span><\/th>/);
    expect(page).toMatch(/label=\{v\.is_supported \? "Enabled" : "Disabled"\}/);
  });
  it("Enable / Disable and Delete are admin-only row actions", () => {
    expect(page).toMatch(/\{staff\.isAdmin && \(\s*<form action=\{setVariantSupported\}>/);
    expect(page).toMatch(/\{v\.is_supported \? "Disable" : "Enable"\}/);
    expect(page).toMatch(/\{staff\.isAdmin && <DeleteProductButton variantId=\{v\.id\}/);
  });
  it("Delete only opens a confirmation dialog; Cancel can't submit; the destructive button is distinct", async () => {
    const { DeleteProductButton } = await import("@/app/admin/DeleteProductButton");
    const html = renderToString(createElement(DeleteProductButton, { variantId: "v1", name: "Nivea Lotion" }));
    expect(html).toMatch(/<button type="button"[^>]*data-testid="product-delete">Delete<\/button>/); // opens the dialog, never submits
    expect(html).toMatch(/<dialog[^>]*data-testid="delete-dialog"/);
    expect(html).not.toMatch(/<dialog[^>]* open/); // closed until clicked
    expect(html).toContain("Delete product?");
    expect(html).toContain("This will remove this product and its product setup from P.O.V.A.");
    expect(html).toMatch(/<button type="button"[^>]*data-testid="delete-cancel"[^>]*>Cancel<\/button>/);
    expect(html).toMatch(/class="[^"]*btnDanger[^"]*"[^>]*data-testid="delete-confirm">Delete product</);
    expect(html.indexOf('name="variantId"')).toBeGreaterThan(html.indexOf("<dialog")); // the delete form lives only inside the dialog
  });
});

describe("clean local development state", () => {
  it("the default local seed is only the two staff accounts (plus rules) — no product or operational data", () => {
    const seed = read("supabase/seed/dev_accounts.sql");
    expect(seed).toContain("dev-admin@pova.test");
    expect(seed).toContain("dev-reviewer@pova.test");
    expect([...seed.matchAll(/insert into ([a-z_.]+)/g)].map((m) => m[1])).toEqual(["auth.users", "public.user_roles"]);
  });
  it("db:dev (and therefore db:reset-local) loads accounts + rules only; demo data only with --demo", () => {
    const dev = read("scripts/dev-db.ts");
    expect(dev).toMatch(/const seed = demo \? \["supabase\/seed\/dev_accounts\.sql", "supabase\/seed\/dev_seed\.sql"\] : \["supabase\/seed\/dev_accounts\.sql"\];/);
    expect(dev).toMatch(/if \(!demo\) \{[\s\S]*?process\.exit\(0\);\s*\}/); // no reference photos copied either
    expect(read("scripts/reset-local.ts")).toMatch(/\["scripts\/dev-db\.ts", plan\.database, /);
    expect(read("scripts/reset-local.ts")).not.toMatch(/--demo/);
    const pkg = JSON.parse(read("package.json")).scripts;
    expect(pkg["db:dev"]).toBe("node scripts/dev-db.ts");
    expect(pkg["db:dev:demo"]).toBe("node scripts/dev-db.ts --demo");
  });
  it("automated tests that rely on demo products still ask for them explicitly", () => {
    for (const f of ["scripts/e2e.sh", "scripts/e2e-real.sh", "scripts/test-storage-purge.sh"]) expect(read(f), f).toMatch(/dev-db\.sh "\$DB" --demo/);
    expect(read("scripts/eval-ai.ts")).toMatch(/"supabase\/seed\/dev_accounts\.sql", "supabase\/seed\/dev_seed\.sql"/);
  });
  it("the demo seed's accounts match the default accounts", () => {
    const accounts = read("supabase/seed/dev_accounts.sql");
    const demo = read("supabase/seed/dev_seed.sql");
    for (const id of ["d0000000-0000-4000-8000-0000000000ad", "d0000000-0000-4000-8000-0000000000be"]) {
      expect(accounts).toContain(id);
      expect(demo).toContain(id);
    }
  });
  it("the local reset ends by clearing only the rebuild's own Activity Log rows — after --yes, the safety checks and the rebuild", () => {
    const reset = read("scripts/reset-local.ts");
    const at = (x: string) => reset.indexOf(x);
    expect(at("await clearBootstrapAudit(withDatabase(plan.databaseUrl, plan.database)")).toBeGreaterThan(at('execFileSync(process.execPath, ["scripts/dev-db.ts"'));
    expect(at("if (!confirmed)")).toBeLessThan(at("await clearBootstrapAudit("));
    expect(at("if (!check.ok)")).toBeLessThan(at("await clearBootstrapAudit("));
    expect([...BOOTSTRAP_AUDIT_TABLES]).toEqual(["system_config", "user_roles", "verification_rule_versions"]);
    const lib = read("scripts/lib/bootstrap-audit.ts");
    expect(lib).toMatch(/where actor_id is not null or not \(object_type = any/); // any real activity → refuse
    expect(lib).toMatch(/is not empty\.`\);/); // any product / operational data → refuse
    expect(lib).toMatch(/truncate table public\.audit_logs restart identity/);
  });
  it("only the local reset uses it: not db:dev / db:dev:demo, not the app", () => {
    const users = ["scripts", "scripts/lib", "src/lib", "src/app/admin"].flatMap((d) => readdirSync(d).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => `${d}/${f}`))
      .filter((f) => !f.endsWith("bootstrap-audit.ts") && read(f).includes("bootstrap-audit"));
    expect(users).toEqual(["scripts/reset-local.ts"]);
    expect(read("scripts/dev-db.ts")).not.toMatch(/audit_logs|truncate/i);
  });
  it("refuses remote, non-pova and production targets before connecting", async () => {
    expect(bootstrapAuditTargetProblems("postgres://postgres:p@127.0.0.1:5432/pova_dev")).toEqual([]);
    for (const u of ["postgres://postgres:x@aws-0-eu-west-1.pooler.supabase.com:6543/postgres", "postgres://postgres:x@db.example.com:5432/pova_dev",
      "postgres://postgres:x@127.0.0.1:5432/postgres", "postgres://postgres:x@localhost:5432/app_dev", "not a url"]) {
      expect(bootstrapAuditTargetProblems(u).length, u).toBeGreaterThan(0);
      await expect(clearBootstrapAudit(u, "development")).rejects.toThrow(/^Refusing/);
    }
    await expect(clearBootstrapAudit("postgres://postgres:p@127.0.0.1:5432/pova_dev", "production")).rejects.toThrow(/APP_ENV is production/);
  });
  it("audit protection itself is unchanged: no migration drops or relaxes the audit_logs triggers", () => {
    const sql = readdirSync("supabase/migrations").map((f) => read(`supabase/migrations/${f}`)).join("\n");
    expect(sql).not.toMatch(/drop trigger[^;]*audit_logs/i);
    expect(sql).not.toMatch(/alter table[^;]*audit_logs[^;]*disable trigger/i);
    expect(sql).toMatch(/create trigger audit_logs_immutable before update on public\.audit_logs/);
    expect(read("supabase/migrations/20261123000010_safe_product_delete.sql")).not.toMatch(/'audit_logs'/); // the narrow delete exception never covers audit rows
    expect(read("package.json")).toMatch(/"test:reset-local": "bash scripts\/test-local-reset\.sh"/);
  });
  it("application roles lose TRUNCATE on the audit log; nothing in the app truncates", () => {
    const m = read("supabase/migrations/20261123000011_audit_log_no_truncate.sql");
    expect(m.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("--"))).toEqual(["revoke truncate on table public.audit_logs from public, anon, authenticated, service_role;"]);
    const app = ["src/lib/server", "src/app/admin", "src/app/api/admin/login/verify"].flatMap((d) => readdirSync(d).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => read(`${d}/${f}`)));
    for (const f of app) expect(f).not.toMatch(/truncate/i);
    const h = read("supabase/migrations/20261123000012_history_no_truncate.sql").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("--")).join(" ").replace(/\s+/g, " ");
    expect(h).toBe("revoke truncate on table public.verification_results, public.review_decisions, public.verification_rule_versions, "
      + "public.genuine_references, public.reference_assets, public.reference_provenance_assets, public.reference_reviews, "
      + "public.counterfeit_patterns from public, anon, authenticated, service_role; "
      + "revoke insert on table public.audit_logs from public, anon, authenticated, service_role;");
    // the pipeline and staff keep their write grants on history tables (only TRUNCATE is gone there)
    expect(h).not.toMatch(/revoke (insert|update|select|all)[^;]*(verification_results|review_decisions)/);
  });
});
