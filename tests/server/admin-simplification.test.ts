import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyState, PageHeader } from "@/app/admin/components";
import { ReferenceFields } from "@/app/admin/ReferenceFields";
import { UploadForm } from "@/app/admin/UploadForm";
import { REQUIRED_VIEWS, uploadField } from "@/lib/references/intake";
import { checkLocalReset } from "../../scripts/lib/local-reset";

const read = (p: string) => readFileSync(p, "utf8");
const tagWith = (html: string, attr: string) => (html.match(new RegExp(`<(?:input|select)[^>]*${attr}[^>]*>`)) ?? [""])[0];

describe("Product Requests page", () => {
  const page = read("src/app/admin/(staff)/requests/page.tsx");
  it("no longer renders the Individual requests section or its per-request list", () => {
    expect(page).not.toMatch(/Individual requests|request-row|setRequestStatus|TechnicalDetails/);
    expect(page).not.toMatch(/from public\.product_verification_requests/); // no separate query for that list
  });
  it("each product group has small Done / Dismiss actions (group level, no per-request list)", () => {
    expect(page).toMatch(/<form action=\{setRequestGroupStatus\}><input type="hidden" name="key" value=\{g\.key\} \/><input type="hidden" name="status" value="actioned" \/>/);
    expect(page).toMatch(/data-testid="request-done">Done</);
    expect(page).toMatch(/<input type="hidden" name="status" value="dismissed" \/>/);
    expect(page).toMatch(/data-testid="request-dismiss">Dismiss</);
    expect((page.match(/<Section /g) ?? []).length).toBe(1); // still only "Open requests by product"
  });
  it("keeps the grouped demand with its action, and a one-line empty state", () => {
    expect(page).toMatch(/title="Open requests by product"/);
    expect(page).toMatch(/data-testid="request-group"/);
    expect(page).toMatch(/<EmptyState title="No open product requests\." testId="requests-empty" \/>/);
  });
  it("the request records and their status action still exist (UI-only simplification)", () => {
    expect(read("src/app/admin/actions.ts")).toMatch(/export async function setRequestStatus/);
  });
});

describe("product form", () => {
  it("manufacturer is a plain text input with the agreed label and placeholder (no picker)", () => {
    const page = read("src/app/admin/(staff)/catalogue/page.tsx");
    const input = (page.match(/<input name="manufacturer"[^>]*>/) ?? [""])[0];
    // Label text followed by its input — any whitespace between (LF or CRLF line endings, indentation).
    expect(page).toMatch(/<label className=\{styles\.field\}>Manufacturer\s*<input name="manufacturer"/);
    expect(input).toMatch(/type="text"/);
    expect(input).toMatch(/placeholder="Enter manufacturer"/);
    expect(input).not.toMatch(/\blist=/);
    expect(page).not.toMatch(/<datalist/);
  });

  it("batch details and every source / evidence field are optional; the four required photos stay required", () => {
    const html = renderToString(createElement(UploadForm, { action: async () => undefined, children: createElement(ReferenceFields) }));
    for (const name of ["batchLot", "manufacturedOn", "expiresOn", "sourceName", "sourceType", "provenanceKind"]) {
      const tag = tagWith(html, `name="${name}"`);
      expect(tag, name).not.toBe("");
      expect(tag, name).not.toMatch(/\brequired\b/);
    }
    expect(html).toContain("Batch details · optional");
    expect(html).toContain("Source &amp; evidence · optional");
    expect(html).toMatch(/<option value=""( selected="")?>Not recorded<\/option>/);
    // Required photo slots: exactly front, back, barcode and batch_expiry (the Batch / expiry PHOTO stays required).
    const required = [...html.matchAll(/data-upload-slot="([a-z_]+)"[^>]*data-required="true"/g)].map((m) => m[1]);
    expect(required).toEqual(REQUIRED_VIEWS.map((v) => uploadField(v)));
    expect(html).not.toMatch(/data-upload-slot="upload_provenance"[^>]*data-required/);
  });
});

describe("packaging photo labels", () => {
  const html = renderToString(createElement(UploadForm, { action: async () => undefined, children: createElement(ReferenceFields) }));
  const slot = (view: string) => (html.match(new RegExp(`<div[^>]*data-upload-slot="upload_${view}"[\\s\\S]*?</span></span>`)) ?? [""])[0];
  it("shows Front · required, Back · required, Barcode · optional, Batch / expiry · optional", () => {
    expect(slot("front")).toMatch(/Front<span[^>]*> · required<\/span>/);
    expect(slot("back")).toMatch(/Back<span[^>]*> · required<\/span>/);
    expect(slot("barcode")).toMatch(/Barcode<span[^>]*> · optional<\/span>/);
    expect(slot("batch_expiry")).toMatch(/Batch \/ expiry<span[^>]*> · optional<\/span>/);
    for (const v of ["barcode", "batch_expiry"]) {
      expect(slot(v)).not.toMatch(/data-required|· required/);
    }
  });
  it("keeps the four main views together up front; the other eight stay under Optional photos", () => {
    const main = html.slice(0, html.indexOf("<details"));
    for (const v of ["front", "back", "barcode", "batch_expiry"]) expect(main).toContain(`data-upload-slot="upload_${v}"`);
    expect(main).not.toContain('data-upload-slot="upload_seal_cap"');
    expect((html.match(/ · required</g) ?? []).length).toBe(2); // only Front and Back anywhere in the form
  });
  it("the continue-reference forms mark only Front and Back as needed to verify", () => {
    for (const f of ["src/app/admin/(staff)/variants/[id]/page.tsx", "src/app/admin/(staff)/references/page.tsx"]) {
      expect(read(f)).toMatch(/hint=\{(x|v)\.required \? "Needed to verify" : undefined\}/);
    }
  });
});

describe("admin page header: one row, primary action at the far right", () => {
  it("the shared header puts the title + intro first and the action in its own right-hand slot", () => {
    const html = renderToString(createElement(PageHeader, { title: "Products", intro: "Products currently supported by P.O.V.A.", action: createElement("a", { href: "/x" }, "+ Add product") }));
    expect(html).toMatch(/^<header class="[^"]*pageHeader[^"]*"><div><h1[^>]*>Products<\/h1><p[^>]*>Products currently supported by P\.O\.V\.A\.<\/p><\/div><div class="[^"]*headerAction[^"]*"><a href="\/x">\+ Add product<\/a><\/div><\/header>$/);
    expect(renderToString(createElement(PageHeader, { title: "Activity Log" }))).not.toContain("headerAction"); // no forced action
  });
  it("is a single horizontal row (title left, action right, vertically centred) that stacks on small phones", () => {
    const css = read("src/app/admin/admin.module.css");
    expect(css).toMatch(/\.pageHeader \{ display: flex; align-items: center; justify-content: space-between;/);
    expect(css).toMatch(/@media \(max-width: 560px\) \{\s*\.pageHeader \{ flex-direction: column; align-items: stretch; \}/);
  });
  it("Products: + Add product lives in the header action (not under the title), admin only, opening the form", () => {
    const page = read("src/app/admin/(staff)/catalogue/page.tsx");
    expect(page).toMatch(/action=\{staff\.isAdmin && <Link href="\/admin\/catalogue\?add=1#add-product" className=\{styles\.btn\} data-testid="add-product-open">\+ Add product<\/Link>\}/);
    expect(page).not.toMatch(/<summary[^>]*>\+ Add product<\/summary>/);
    expect(page).toMatch(/\{staff\.isAdmin && adding && \(/);
  });
  it("only pages with a page-level primary action pass one (no button forced onto other pages)", () => {
    const withAction = ["page.tsx", "catalogue/page.tsx", "references/page.tsx", "reviews/page.tsx", "requests/page.tsx", "intelligence/page.tsx", "rules/page.tsx", "audit/page.tsx"]
      .filter((f) => /<PageHeader[\s\S]*?action=\{/.test((read(`src/app/admin/(staff)/${f}`).match(/<PageHeader[\s\S]*?\/>/) ?? [""])[0]));
    expect(withAction).toEqual(["catalogue/page.tsx", "references/page.tsx"]); // Add product; Capture a new reference
  });
});

describe("concise empty states", () => {
  it("an empty state is one line unless extra text is given", () => {
    const html = renderToString(createElement(EmptyState, { title: "No open product requests." }));
    expect(html).toContain("No open product requests.");
    expect((html.match(/<p/g) ?? []).length).toBe(1);
  });
  it("admin pages use one-line empty states (no explanatory second sentence)", () => {
    for (const f of ["page.tsx", "references/page.tsx", "reviews/page.tsx", "audit/page.tsx", "requests/page.tsx", "catalogue/page.tsx", "intelligence/page.tsx"]) {
      const src = read(`src/app/admin/(staff)/${f}`);
      expect(src, f).not.toMatch(/<EmptyState title="[^"]*">/); // no children paragraph
    }
  });
  it("page introductions are one short sentence", () => {
    for (const f of ["page.tsx", "catalogue/page.tsx", "references/page.tsx", "reviews/page.tsx", "requests/page.tsx", "intelligence/page.tsx", "rules/page.tsx", "audit/page.tsx"]) {
      for (const m of read(`src/app/admin/(staff)/${f}`).matchAll(/<PageHeader[^>]*intro="([^"]+)"/g)) {
        const intro = m[1] ?? "";
        expect(intro.split(/(?<=\.)\s/).length, `${f}: ${intro}`).toBe(1);
        expect(intro.length, `${f}: ${intro}`).toBeLessThanOrEqual(90);
      }
    }
  });
});

describe("local reset guard (never production or remote)", () => {
  const cwd = "/work/pova";
  const local = { APP_ENV: "development", STORAGE_PROVIDER: "local", AUTH_PROVIDER: "dev", DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/pova_dev", LOCAL_STORAGE_DIR: ".data/storage" };
  it("allows a local database and a storage folder inside the project, clearing only the app's photo folders", () => {
    const r = checkLocalReset(local, cwd);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.database).toBe("pova_dev");
      // Platform-independent: resolve the expected root the same way the OS does (C:\\… on Windows, /… elsewhere).
      const root = path.resolve(cwd, ".data/storage");
      expect(r.plan.storageDir).toBe(root);
      expect(r.plan.bucketDirs).toEqual(
        ["scan-images", "reference-assets", "reference-provenance", "counterfeit-assets", "report-images", "request-images"].map((b) => path.join(root, b)));
      for (const d of r.plan.bucketDirs) expect(path.relative(root, d).includes("..") || path.isAbsolute(path.relative(root, d))).toBe(false);
    }
  });
  it("refuses production, Supabase providers, remote hosts, non-pova databases and storage outside the project", () => {
    const bad: Record<string, string>[] = [
      { ...local, APP_ENV: "production" },
      { ...local, STORAGE_PROVIDER: "supabase" },
      { ...local, AUTH_PROVIDER: "supabase" },
      { ...local, DATABASE_URL: "postgres://postgres:x@aws-0-eu-west-1.pooler.supabase.com:6543/postgres" },
      { ...local, DATABASE_URL: "postgres://postgres:x@db.example.com:5432/pova_dev" },
      { ...local, DATABASE_URL: "postgres://postgres:x@127.0.0.1:5432/postgres" },
      { ...local, LOCAL_STORAGE_DIR: "/" },
      { ...local, LOCAL_STORAGE_DIR: "../elsewhere" },
      { ...local, LOCAL_STORAGE_DIR: "." }
    ];
    for (const env of bad) expect(checkLocalReset(env, cwd).ok, JSON.stringify(env)).toBe(false);
  });
  it("is wired as a separate opt-in command that changes nothing without --yes", () => {
    expect(JSON.parse(read("package.json")).scripts["db:reset-local"]).toBe("node scripts/reset-local.ts");
    const script = read("scripts/reset-local.ts");
    expect(script).toMatch(/const confirmed = args\.includes\("--yes"\)/);
    expect(script.indexOf("if (!confirmed)")).toBeLessThan(script.indexOf("rmSync(d"));
  });
});
