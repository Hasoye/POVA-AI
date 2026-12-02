import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildReferenceUploads, imageProblem, missingRequiredViews, PROVENANCE_KIND_FIELD, PROVENANCE_UPLOAD_FIELD, REFERENCE_VIEWS, REQUIRED_VIEWS,
  uploadField, uploadFieldsFromForm, type ReferenceView, type VerifiedUpload
} from "@/lib/references/intake";
import { finalPathFor, signGrant, verifyGrant, type UploadGrant } from "@/lib/references/upload-token";
import { MAX_UPLOAD_BYTES } from "@/lib/security/upload";

vi.mock("server-only", () => ({}));

// Small but valid magic bytes for each allowed type (validateImageUpload checks magic bytes, not names).
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(32).fill(7)]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32).fill(1)]);
const SECRET = "test-session-secret-test-session-secret-0123";
const STAFF = "00000000-0000-4000-8000-00000000000b";
const OTHER_STAFF = "00000000-0000-4000-8000-00000000000c";

/** A ready grant as the server issues it after a successful single-image upload. */
const readyGrant = (use: "reference" | "provenance" | "counterfeit", view?: ReferenceView, staff = STAFF, over: Partial<UploadGrant> = {}) =>
  signGrant({ t: "ready", use, ...(view ? { view } : {}), s: staff, p: `staging/${staff}/${randomUUID()}.jpg`, n: 1234, e: Date.now() + 60_000, ...over }, SECRET);
const verify = (token: string): VerifiedUpload | null => {
  const g = verifyGrant(token, SECRET, { t: "ready", staffId: STAFF });
  return g ? { use: g.use, ...(g.view ? { view: g.view } : {}), path: g.p, bytes: g.n ?? 0 } : null;
};
/** All four primary views (front, back, barcode, batch_expiry) — only front and back are required. */
const PRIMARY4 = ["front", "back", "barcode", "batch_expiry"] as const;
const fieldsFor = (views: readonly ReferenceView[], extra: [string, string][] = []) =>
  new Map<string, string>([...views.map((v): [string, string] => [uploadField(v), readyGrant("reference", v)]), ...extra]);

describe("structured reference photos (per-image uploads)", () => {
  it("requires only front and back; barcode, batch / expiry and the other eight views are optional", () => {
    expect(REQUIRED_VIEWS).toEqual(["front", "back"]);
    expect(REFERENCE_VIEWS.filter((v) => !v.required).map((v) => v.view)).toEqual(
      ["barcode", "batch_expiry", "left_side", "right_side", "top", "bottom", "seal_cap", "logo_detail", "overall", "other_detail"]);
    expect(REFERENCE_VIEWS.filter((v) => v.primary).map((v) => v.view)).toEqual(["front", "back", "barcode", "batch_expiry"]);
  });

  it("refuses an intake missing any required view, naming each one", () => {
    const r = buildReferenceUploads(fieldsFor(["front"]), undefined, verify);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["Back photo is required."]);
    const noFront = buildReferenceUploads(fieldsFor(["back", "barcode", "batch_expiry"]), undefined, verify);
    expect(noFront.ok).toBe(false);
    if (!noFront.ok) expect(noFront.errors).toEqual(["Front photo is required."]);
    expect(buildReferenceUploads(fieldsFor(["front", "back"]), undefined, verify).ok).toBe(true); // barcode / batch photos optional
  });

  it("maps every view exactly to the slot it was uploaded in, regardless of order", () => {
    const order = ["seal_cap", "batch_expiry", "logo_detail", "front", "barcode", "back"] as const;
    const fields = fieldsFor(order);
    const r = buildReferenceUploads(fields, undefined, verify);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const byView = Object.fromEntries(r.uploads.photos.map((p) => [p.view, p.path]));
    for (const v of order) expect(byView[v]).toBe(verify(fields.get(uploadField(v)) ?? "")?.path);
    expect(r.uploads.provenance).toBeNull();
  });

  it("a grant only fills the slot it was issued for (a Front upload can't become Back)", () => {
    const fields = fieldsFor(["front", "barcode", "batch_expiry"], [[uploadField("back"), readyGrant("reference", "front")]]);
    const r = buildReferenceUploads(fields, undefined, verify);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["Back photo: upload it again (the upload expired or isn't valid)."]);
  });

  it("refuses forged, expired, other-staff and raw (not yet validated) grants", () => {
    const tampered = readyGrant("reference", "back").replace(/^./, "x");
    for (const bad of [tampered, readyGrant("reference", "back", STAFF, { e: Date.now() - 1 }), readyGrant("reference", "back", OTHER_STAFF),
      signGrant({ t: "raw", use: "reference", view: "back", s: STAFF, p: `staging/${STAFF}/${randomUUID()}.jpg`, e: Date.now() + 60_000 }, SECRET), "not-a-grant"]) {
      const r = buildReferenceUploads(fieldsFor(["front", "barcode", "batch_expiry"], [[uploadField("back"), bad]]), undefined, verify);
      expect(r.ok).toBe(false);
    }
  });

  it("refuses a grant signed with another secret, and paths the server didn't issue", () => {
    const foreign = signGrant({ t: "ready", use: "reference", view: "back", s: STAFF, p: `${STAFF}/${randomUUID()}.jpg`, n: 1, e: Date.now() + 60_000 }, "another-secret-another-secret-another-secret");
    expect(verify(foreign)).toBeNull();
    // Another owner's folder, traversal, a non-JPEG processed file, or a final (already attached) path.
    for (const p of [`staging/${OTHER_STAFF}/${randomUUID()}.jpg`, `staging/${STAFF}/../${randomUUID()}.jpg`, `staging/${STAFF}/${randomUUID()}.png`, `${STAFF}/${randomUUID()}.jpg`]) {
      expect(verify(readyGrant("reference", "back", STAFF, { p }))).toBeNull();
    }
  });

  it("refuses unknown photo slots instead of guessing a view", () => {
    const r = buildReferenceUploads(fieldsFor(REQUIRED_VIEWS, [["upload_receipt", readyGrant("reference", "front")]]), undefined, verify);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["Unknown photo field: upload_receipt."]);
  });

  it("the form carries only small text grants — files are never read from it", () => {
    const fd = new FormData();
    fd.set(uploadField("front"), "grant-a");
    fd.set(uploadField("top"), ""); // empty optional slot
    fd.append("photo_back", new File([JPEG as BlobPart], "b.jpg", { type: "image/jpeg" })); // a file sneaked in is ignored
    fd.set("sourceName", "Shop");
    expect([...uploadFieldsFromForm(fd).entries()]).toEqual([[uploadField("front"), "grant-a"]]);
  });

  it("per-image checks: real type by magic bytes (not name) and the 10 MB limit", () => {
    expect(imageProblem("Top", JPEG.length, JPEG)).toBeNull();
    expect(imageProblem("Top", PNG.length, PNG)).toBeNull();
    expect(imageProblem("Top", 20, new TextEncoder().encode("<svg>not an image"))).toBe("Top: use a JPEG, PNG or WebP image.");
    expect(imageProblem("Overall", MAX_UPLOAD_BYTES + 1, JPEG)).toBe("Overall: the image must be 10 MB or smaller.");
  });
});

describe("required-view completeness", () => {
  it("needs exactly front and back; barcode, batch / expiry and other views are never required", () => {
    expect(missingRequiredViews([])).toEqual(["front", "back"]);
    expect(missingRequiredViews(["front", "back"])).toEqual([]);
    expect(missingRequiredViews(["front", "back", "barcode", "batch_expiry"])).toEqual([]);
    expect(missingRequiredViews(["front", "barcode", "batch_expiry", "left_side", "right_side", "top", "bottom", "seal_cap", "logo_detail", "overall", "other_detail"])).toEqual(["back"]);
  });
  it("proof-of-purchase kinds can't stand in for a required view", () => {
    expect(missingRequiredViews(["receipt", "invoice", "front"])).toEqual(["back"]);
  });
});

describe("provenance evidence stays separate", () => {
  it("is returned apart from photos, with its kind", () => {
    const prov = readyGrant("provenance");
    const r = buildReferenceUploads(fieldsFor(REQUIRED_VIEWS, [[PROVENANCE_UPLOAD_FIELD, prov]]), "receipt", verify);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.uploads.provenance).toEqual({ kind: "receipt", path: verify(prov)?.path, bytes: 1234 });
    expect(r.uploads.photos.some((p) => p.path === r.uploads.provenance?.path)).toBe(false); // never among comparison photos
    expect(r.uploads.photos).toHaveLength(2);
  });

  it("a proof-of-purchase upload can't fill a comparison slot, and a comparison photo can't be proof of purchase", () => {
    const asFront = buildReferenceUploads(fieldsFor(["back", "barcode", "batch_expiry"], [[uploadField("front"), readyGrant("provenance")]]), undefined, verify);
    expect(asFront.ok).toBe(false);
    const asProof = buildReferenceUploads(fieldsFor(REQUIRED_VIEWS, [[PROVENANCE_UPLOAD_FIELD, readyGrant("reference", "front")]]), "receipt", verify);
    expect(asProof.ok).toBe(false);
  });

  it("requires a known evidence type", () => {
    const noKind = buildReferenceUploads(fieldsFor(REQUIRED_VIEWS, [[PROVENANCE_UPLOAD_FIELD, readyGrant("provenance")]]), "selfie", verify);
    expect(noKind.ok).toBe(false);
    if (!noKind.ok) expect(noKind.errors).toEqual(["Choose what the proof of purchase / source evidence is."]);
  });

  it("comparison code reads only reference_assets, never the provenance table or bucket", () => {
    const scans = readFileSync("src/lib/server/scans.ts", "utf8");
    expect(scans).not.toMatch(/reference_provenance_assets|reference-provenance/);
    expect(scans).toMatch(/from public\.reference_assets a\s+join public\.genuine_references r on r\.id = a\.reference_id and r\.status = 'verified'/);
  });
});

// ---------------------------------------------------------------- the server actions, with the DB/storage mocked
type Q = { sql: string; values: unknown[] };
const queries: Q[] = [];
let assetViews: (string | null)[] = []; // what `select view from public.reference_assets` returns in the mocked DB
let duplicateVariant: { id: string }[] = []; // what the Add product duplicate check finds
let existingManufacturer: { id: string }[] = []; // what the manufacturer-by-name lookup finds
let currentSource: { source_type: string }[] = []; // the source currently recorded on the reference being verified
// Product requests in the mocked DB (status changes are applied, so open demand can be re-read).
// Edit product / delete product fixtures in the mocked DB.
type EditRef = { id: string; status: string; packaging_version_id: string; source_type: string; source_name: string; batch_lot: string | null; manufactured_on: string | null; expires_on: string | null; region: string | null };
let editRef: EditRef[] = [];
let editAssets: { id: string; view: string; storage_path: string; bytes: number }[] = [];
let editProofs: { id: string; kind: string; storage_path: string; bytes: number }[] = [];
let replacesRow: { old: string }[] = [];
let deleteOutcome: { rows: { bucket: string; storage_path: string }[] } | { error: string } = { rows: [] };
const requests: { id: string; product_name: string | null; manufacturer_name: string | null; variant_id: string | null; status: string; created_at: Date }[] = [];
let variantRegion: { region: string | null }[] = [{ region: "NG" }]; // the product an updated version is added to
const attachedPaths = new Set<string>(); // storage paths already attached to some reference in the mocked DB
const puts: { bucket: string; path: string }[] = [];
const REF_ID = "6b000000-0000-4000-8000-000000000001";
class Redirect extends Error { constructor(public url: string) { super(url); } }

vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Redirect(u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/server/auth", () => ({ auth: () => ({ currentUserId: async () => STAFF }) }));
vi.mock("@/lib/server/admin", () => {
  class StaffFacingError extends Error {}
  return {
    StaffFacingError,
    requireStaff: async () => ({ userId: STAFF, isAdmin: false, isReviewer: true, email: null }),
    requireAdmin: async () => ({ userId: STAFF, isAdmin: true, isReviewer: false, email: null }),
    adminErrorMessage: (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?ERROR:\s*/, "") : String(e))
  };
});
vi.mock("@/lib/server/image", () => ({ processImage: async (b: Uint8Array) => ({ bytes: b, issues: [] }) }));
// Photo check (reference ⇄ product consistency): by default checked and consistent; tests change `photoCheck`.
const photoCheck: { state: "ok" | "none" | "stale" | "blocked" } = { state: "ok" };
vi.mock("@/lib/server/reference-ai", () => ({
  consistencyFor: async () => photoCheck.state === "none" ? { check: null, stale: false, report: null, suggestions: null }
    : { check: { fingerprint: "f" }, stale: photoCheck.state === "stale", suggestions: null,
        report: photoCheck.state === "blocked"
          ? { blocked: true, summary: "conflicts", items: [{ key: "size", label: "Size", state: "conflict", material: true, note: "The photos show 1 kg, the product is registered as 700 g." }] }
          : { blocked: false, summary: "consistent", items: [] } },
  checkReference: async () => ({ ok: true, reused: false }),
  photoFingerprint: () => "f", referencePhotos: async () => [], currentFingerprint: async () => "f", saveCheck: async () => undefined, verifyReading: () => null
}));
const aiState: { state: string } = { state: "available" };
vi.mock("@/lib/server/ai-guard", () => ({
  aiServiceStatus: async () => ({ state: aiState.state, diag: null, retryAfterSeconds: null }),
  adminAiStatus: async () => ({ state: aiState.state, diag: null })
}));
const envExtra: { CRON_SECRET?: string } = {};
vi.mock("@/lib/server/env", () => ({ serverEnv: () => ({ SESSION_SECRET: SECRET, STORAGE_PROVIDER: "local", ...envExtra }) }));
// In-memory private storage: write-once like the real providers.
const objects = new Map<string, Uint8Array>();
const created = new Map<string, number>(); // object key → creation time (for the cleanup job)
vi.mock("@/lib/server/storage", () => ({
  storage: () => ({
    directUpload: async () => null,
    copy: async (bucket: string, from: string, to: string) => {
      const src = objects.get(`${bucket}:${from}`);
      if (!src) return "missing";
      if (objects.has(`${bucket}:${to}`)) return "exists";
      objects.set(`${bucket}:${to}`, src);
      return "copied";
    },
    listStaging: async (bucket: string) => [...objects.keys()].filter((k) => k.startsWith(`${bucket}:staging/`))
      .map((k) => ({ path: k.slice(bucket.length + 1), createdAt: created.get(k) ?? Date.now() })),
    put: async (bucket: string, path: string, bytes: Uint8Array) => {
      if (objects.has(`${bucket}:${path}`)) throw new Error("exists");
      objects.set(`${bucket}:${path}`, bytes);
      puts.push({ bucket, path });
    },
    get: async (bucket: string, path: string) => objects.get(`${bucket}:${path}`) ?? null,
    remove: async (bucket: string, paths: string[]) => { for (const p of paths) objects.delete(`${bucket}:${p}`); }
  })
}));
vi.mock("@/lib/server/db", () => ({
  // Connection used by the cleanup job: sql(identifier) + a lookup of rows pointing at the given storage paths.
  db: () => Object.assign((first: TemplateStringsArray | string, ...values: unknown[]) => {
    if (typeof first === "string") return { identifier: first };
    queries.push({ sql: first.join("?").replace(/\s+/g, " "), values });
    return Promise.resolve((values[1] as string[]).filter((p) => attachedPaths.has(p)).map((storage_path) => ({ storage_path })));
  }, {}),
  asUser: async (_uid: string, fn: (tx: unknown) => Promise<unknown>) => {
    const tx = Object.assign(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?").replace(/\s+/g, " ");
      queries.push({ sql, values });
      if (/select product_id from public\.product_variants where id = \?/.test(sql)) return [{ product_id: "20000000-0000-4000-8000-000000000001" }];
      // Edit product reads the current identity first (unchanged here, so no trusted reference is reopened).
      if (/select v\.product_id, p\.brand, p\.name, v\.net_content as net, v\.name as variant/.test(sql)) return [{ product_id: "20000000-0000-4000-8000-000000000001", brand: "Nivea", name: "Body Lotion", net: "400 ml", variant: "Standard" }];
      if (/from public\.genuine_references r join public\.packaging_versions pv on pv\.id = r\.packaging_version_id join public\.reference_sources s/.test(sql)) return editRef;
      if (/select id, view, storage_path, bytes from public\.reference_assets/.test(sql)) return editAssets;
      if (/select id, kind, storage_path, bytes from public\.reference_provenance_assets/.test(sql)) return editProofs;
      if (/from public\.reference_feature_values f/.test(sql)) return replacesRow;
      if (/select \* from public\.delete_unused_product_variant\(\?\)/.test(sql)) {
        if ("error" in deleteOutcome) throw new Error(deleteOutcome.error);
        return deleteOutcome.rows;
      }
      if (/from public\.packaging_versions/.test(sql)) return [{ id: "40000000-0000-4000-8000-000000000001" }];
      if (/select view from public\.reference_assets/.test(sql)) return assetViews.map((view) => ({ view }));
      if (/select v\.id from public\.product_variants v join public\.products/.test(sql)) return duplicateVariant;
      if (/select id from public\.manufacturers where/.test(sql)) return existingManufacturer;
      if (/from public\.product_verification_requests where status in \('unverified', 'under_review'\)/.test(sql)) return requests.filter((r) => ["unverified", "under_review"].includes(r.status));
      if (/from public\.product_variants v join public\.products p on p\.id = v\.product_id$/.test(sql.trim()) || /as name_only/.test(sql)) return [];
      if (/update public\.product_verification_requests set status = \?/.test(sql)) {
        const [status, ids] = values as [string, string[]];
        const hit = requests.filter((r) => ids.includes(r.id) && ["unverified", "under_review"].includes(r.status));
        for (const r of hit) r.status = status;
        return hit.map((r) => ({ id: r.id }));
      }
      if (/select s\.source_type::text as source_type from public\.genuine_references/.test(sql)) return currentSource;
      if (/select region from public\.product_variants/.test(sql)) return variantRegion;
      if (/select 1 from public\.reference_assets where storage_path = any/.test(sql)) return (values[0] as string[]).some((p) => attachedPaths.has(p)) ? [{}] : [];
      if (/select variant_id, signature, scan_count from public\.emerging_anomaly_clusters/.test(sql)) return [{ variant_id: "30000000-0000-4000-8000-000000000001", signature: "packaging:logo_position", scan_count: 8 }];
      if (/returning id/.test(sql)) return [{ id: REF_ID }];
      return [];
    }, { json: (v: unknown) => ({ json: v }) });
    return fn(tx);
  }
}));

const baseForm = () => {
  const fd = new FormData();
  fd.set("variantId", "30000000-0000-4000-8000-000000000001");
  fd.set("packagingVersionId", "40000000-0000-4000-8000-000000000001");
  fd.set("sourceType", "internal_verified");
  fd.set("sourceName", "P.O.V.A purchase, Ikeja");
  fd.set("batchLot", "DD2611A");
  fd.set("manufacturedOn", "2026-01-10");
  fd.set("expiresOn", "2027-01-10");
  return fd;
};
/** An uploaded, processed photo waiting in staging/ — and its grant. */
const staged = (use: "reference" | "provenance" | "counterfeit", view?: ReferenceView) => {
  const t = readyGrant(use, view);
  const path = verify(t)?.path ?? "";
  const bucket = use === "reference" ? "reference-assets" : use === "provenance" ? "reference-provenance" : "counterfeit-assets";
  objects.set(`${bucket}:${path}`, JPEG);
  return { token: t, path, final: finalPathFor(path), bucket };
};
/** Puts the grant for an already-uploaded photo into its slot field; returns the final path a save stores. */
const grant = (fd: FormData, view: ReferenceView) => { const u = staged("reference", view); fd.set(uploadField(view), u.token); return u.final; };
const grantProvenance = (fd: FormData, kind = "receipt") => { const u = staged("provenance"); fd.set(PROVENANCE_UPLOAD_FIELD, u.token); fd.set(PROVENANCE_KIND_FIELD, kind); return u.final; };
const outcome = async (p: Promise<unknown>) => { try { await p; return ""; } catch (e) { return e instanceof Redirect ? e.url : String(e); } };

describe("createReference / reviewReference actions", () => {
  beforeEach(() => { queries.length = 0; puts.length = 0; assetViews = []; });

  it("stores each photo under its exact view, provenance separately, and the reference as pending", async () => {
    const { createReference } = await import("@/app/admin/actions");
    const fd = baseForm();
    // Scrambled order, receipt in the middle. Photos were uploaded one by one beforehand; the form carries grants only.
    const paths: Record<string, string | undefined> = {};
    paths.barcode = grant(fd, "barcode");
    const provPathSent = grantProvenance(fd, "invoice");
    for (const v of ["front", "batch_expiry", "logo_detail", "back"] as const) paths[v] = grant(fd, v);
    const url = await outcome(createReference(fd));
    expect(url).toMatch(/\?ok=Reference%20added%20as%20Pending/);

    const ref = queries.find((q) => /insert into public\.genuine_references/.test(q.sql));
    expect(ref?.sql).toMatch(/'pending'/); // never trusted on upload
    expect(ref?.values).toEqual(expect.arrayContaining(["DD2611A", "2026-01-10", "2027-01-10", STAFF]));
    expect(queries.some((q) => /update public\.(genuine_references|product_variants)/.test(q.sql))).toBe(false); // no auto-verify, no auto-support

    const assets = queries.filter((q) => /insert into public\.reference_assets/.test(q.sql));
    expect(assets.map((q) => q.values[2])).toEqual(["front", "back", "barcode", "batch_expiry", "logo_detail"]);
    for (const q of assets) expect(q.values[1]).toBe(paths[String(q.values[2])]); // each path stays with its own view

    const prov = queries.filter((q) => /insert into public\.reference_provenance_assets/.test(q.sql));
    expect(prov).toHaveLength(1);
    expect(prov[0]?.values[1]).toBe("invoice");
    expect(prov[0]?.values[2]).toBe(provPathSent);
    // The provenance file never lands in the comparison table.
    expect(assets.some((q) => q.values[1] === provPathSent)).toBe(false);
    // Saving the form moves no image bytes: they were uploaded and processed per image beforehand.
    expect(puts).toHaveLength(0);
  });

  it("refuses missing required photos and invalid images before touching the database", async () => {
    const { createReference } = await import("@/app/admin/actions");
    const fd = baseForm();
    grant(fd, "front");
    fd.set(uploadField("back"), "forged-or-failed-upload");
    const url = decodeURIComponent(await outcome(createReference(fd)));
    expect(url).toContain("error=");
    expect(url).toContain("Back photo: upload it again");
    expect(url).not.toContain("Barcode photo is required."); // barcode / batch photos are optional
    expect(queries).toHaveLength(0);
    expect(puts).toHaveLength(0);
  });

  it("refuses an expiry date before the manufacturing date", async () => {
    const { createReference } = await import("@/app/admin/actions");
    const fd = baseForm();
    fd.set("manufacturedOn", "2027-02-01");
    fd.set("expiresOn", "2026-01-01");
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    expect(decodeURIComponent(await outcome(createReference(fd)))).toContain("error=The expiry date must be on or after the manufacture date.");
    expect(queries).toHaveLength(0);
  });

  const verifyForm = (method = "Bought sealed; inspected") => {
    const fd = new FormData();
    fd.set("id", REF_ID); fd.set("back", "/admin/references"); fd.set("to", "verified"); fd.set("method", method);
    return fd;
  };
  const verifiedUpdate = () => queries.find((q) => /update public\.genuine_references set status = 'verified'/.test(q.sql));

  it("refuses to verify an incomplete reference even with a verification method (server-side, nothing updated)", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["front", "barcode", "batch_expiry"];
    const url = decodeURIComponent(await outcome(reviewReference(verifyForm())));
    expect(url).toContain("error=Complete the required product photos before verifying this reference. Missing: Back.");
    expect(verifiedUpdate()).toBeUndefined();
  });

  it("names the single missing required view", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["back", "barcode", "batch_expiry", "seal_cap", "logo_detail"]; // optional views don't make up for front
    const url = decodeURIComponent(await outcome(reviewReference(verifyForm())));
    expect(url).toContain("Missing: Front.");
    expect(verifiedUpdate()).toBeUndefined();
  });

  it("legacy 'detail' photos and an empty reference don't count as required views", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["front", "detail", null];
    expect(decodeURIComponent(await outcome(reviewReference(verifyForm())))).toContain("Missing: Back.");
    assetViews = [];
    expect(decodeURIComponent(await outcome(reviewReference(verifyForm())))).toContain("Missing: Front, Back.");
    expect(verifiedUpdate()).toBeUndefined();
  });

  it("a Front + Back reference passes the completeness check and can be verified (barcode / batch photos not needed)", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["front", "back"];
    expect(await outcome(reviewReference(verifyForm()))).toContain("ok=");
    expect(verifiedUpdate()?.values).toEqual([STAFF, "Bought sealed; inspected", REF_ID]);
  });

  it("verifies when all four primary views exist (completeness checked before the update)", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["batch_expiry", "barcode", "back", "front"]; // no optional views at all
    const url = await outcome(reviewReference(verifyForm()));
    expect(url).toContain("ok=");
    const check = queries.findIndex((q) => /select view from public\.reference_assets/.test(q.sql));
    const update = queries.findIndex((q) => /update public\.genuine_references set status = 'verified'/.test(q.sql));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(update).toBeGreaterThan(check);
    expect(queries[check]?.values).toEqual([REF_ID]);
  });

  it("one-staff MVP: the same staff member can deliberately verify their own complete reference (verifier recorded)", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["front", "back", "barcode", "batch_expiry", "overall"];
    const url = await outcome(reviewReference(verifyForm()));
    expect(url).toContain("ok=");
    expect(verifiedUpdate()?.values).toEqual([STAFF, "Bought sealed; inspected", REF_ID]);
    // No uploader ≠ verifier rule in the action (a stricter rule can be added later in the DB guard).
    expect(queries.some((q) => /uploaded_by/.test(q.sql))).toBe(false);
    // Source trust is still enforced by the database guard on this same UPDATE (social media / user submissions refused).
  });

  it("other review actions don't need complete photos (e.g. rejecting an incomplete capture)", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["front"];
    const fd = new FormData();
    fd.set("id", REF_ID); fd.set("back", "/admin/references"); fd.set("to", "rejected");
    expect(await outcome(reviewReference(fd))).toContain("ok=");
    expect(queries.some((q) => /select view from public\.reference_assets/.test(q.sql))).toBe(false);
  });

  it("verifying still requires a stated verification method", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    const fd = new FormData();
    fd.set("id", REF_ID); fd.set("back", "/admin/references"); fd.set("to", "verified");
    expect(decodeURIComponent(await outcome(reviewReference(fd)))).toContain("verification method is required");
  });
});

// ---------------------------------------------------------------- the simple Products forms (same mocked DB/storage)
const productForm = () => {
  const fd = new FormData();
  fd.set("productName", "Nivea Nourishing Body Lotion 400 ml");
  fd.set("brand", "Nivea");
  fd.set("size", "400 ml");
  fd.set("category", "personal_care");
  fd.set("manufacturer", "Beiersdorf");
  fd.set("market", "Nigeria");
  fd.set("sourceType", "internal_verified");
  fd.set("sourceName", "Shoprite Lekki");
  fd.set("batchLot", "NV2611");
  fd.set("expiresOn", "2028-01-31");
  return fd;
};
const inserted = (table: string) => queries.filter((q) => new RegExp(`insert into public\\.${table} `).test(q.sql));

describe("Add product (one form → existing catalogue model)", () => {
  beforeEach(() => { queries.length = 0; puts.length = 0; duplicateVariant = []; });

  it("creates manufacturer → product → variant → current packaging version → Pending reference in one go", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    const fd = productForm();
    grant(fd, "batch_expiry");
    const provPath = grantProvenance(fd);
    for (const v of ["front", "barcode", "back", "seal_cap"] as const) grant(fd, v);
    const url = decodeURIComponent(await outcome(addProduct(fd)));
    expect(url).toMatch(/^\/admin\/variants\/[0-9a-f-]{36}\?ok=Product saved/);

    const order = queries.filter((q) => /^insert/.test(q.sql.trim())).map((q) => q.sql.match(/insert into public\.(\w+)/)?.[1]);
    expect(order).toEqual(["manufacturers", "products", "product_variants", "packaging_versions", "reference_sources", "genuine_references",
      "reference_assets", "reference_assets", "reference_assets", "reference_assets", "reference_assets", "reference_provenance_assets"]);
    expect(inserted("manufacturers")[0]?.values).toEqual(["Beiersdorf"]);
    expect(inserted("products")[0]?.values).toEqual([REF_ID, "Nivea", "Nourishing Body Lotion", "personal_care"]); // brand / name / size kept apart for scan identification
    expect(inserted("product_variants")[0]?.values).toEqual([REF_ID, "Standard", "400 ml", "other_unknown", "Nigeria"]);
    expect(inserted("packaging_versions")[0]?.sql).toMatch(/'current'/);
    expect(inserted("genuine_references")[0]?.sql).toMatch(/'pending'/); // never trusted on creation
    expect(inserted("genuine_references")[0]?.values).toEqual(expect.arrayContaining(["NV2611", "2028-01-31", STAFF]));
    expect(inserted("reference_assets").map((q) => q.values[2])).toEqual(["front", "back", "barcode", "batch_expiry", "seal_cap"]);
    expect(inserted("reference_provenance_assets")[0]?.values.slice(1, 3)).toEqual(["receipt", provPath]); // evidence apart from comparison photos
    expect(inserted("reference_assets").some((q) => q.values[1] === provPath)).toBe(false);
    expect(queries.some((q) => /^update|^delete/.test(q.sql.trim()))).toBe(false); // no auto-verify, no auto-support
  });

  it("reuses an existing manufacturer by name instead of creating a second one", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    const fd = productForm();
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    await outcome(addProduct(fd));
    const lookup = queries.find((q) => /select id from public\.manufacturers where lower\(regexp_replace/.test(q.sql));
    expect(lookup?.values).toEqual(["Beiersdorf"]);
  });

  it("refuses missing required photos, category or an invalid source type before touching the database", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    const fd = productForm();
    grant(fd, "front");
    const url = decodeURIComponent(await outcome(addProduct(fd)));
    expect(url).toContain("/admin/catalogue?add=1&name=Nivea Nourishing Body Lotion 400 ml&error=");
    expect(url).toContain("Back photo is required.");
    const noCategory = productForm(); noCategory.delete("category");
    for (const v of REQUIRED_VIEWS) grant(noCategory, v);
    expect(decodeURIComponent(await outcome(addProduct(noCategory)))).toContain("error=Choose a category.");
    const badSource = productForm(); badSource.set("sourceType", "best_guess");
    for (const v of REQUIRED_VIEWS) grant(badSource, v);
    expect(decodeURIComponent(await outcome(addProduct(badSource)))).toContain("error=Choose a valid source type.");
    expect(queries).toHaveLength(0);
    expect(puts).toHaveLength(0);
  });

  it("derives brand and size from the name when they're not sent", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    const fd = productForm(); fd.delete("brand"); fd.delete("size");
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    await outcome(addProduct(fd));
    expect(inserted("products")[0]?.values.slice(1, 3)).toEqual(["Nivea", "Nourishing Body Lotion"]);
    expect(inserted("product_variants")[0]?.values[2]).toBe("400 ml");
  });

  it("refuses a product that's already listed (same brand, name and size) — nothing is inserted", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    duplicateVariant = [{ id: "30000000-0000-4000-8000-000000000001" }];
    const fd = productForm();
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    expect(decodeURIComponent(await outcome(addProduct(fd)))).toContain("already in Products");
    expect(queries.some((q) => /^insert/.test(q.sql.trim()))).toBe(false);
  });
});

describe("Add updated version", () => {
  beforeEach(() => { queries.length = 0; puts.length = 0; variantRegion = [{ region: "NG" }]; });
  const versionForm = () => {
    const fd = new FormData();
    fd.set("variantId", "30000000-0000-4000-8000-000000000001");
    fd.set("versionLabel", "2027 redesign");
    fd.set("sourceType", "manufacturer");
    fd.set("sourceName", "Beiersdorf Nigeria");
    return fd;
  };

  it("adds a new current version with its own Pending reference; the old one stays recognised, never overwritten or retired", async () => {
    const { addUpdatedVersion } = await import("@/app/admin/actions");
    const fd = versionForm();
    for (const v of PRIMARY4) grant(fd, v);
    const url = decodeURIComponent(await outcome(addUpdatedVersion(fd)));
    expect(url).toContain("/admin/variants/30000000-0000-4000-8000-000000000001?ok=Updated version added");
    const updates = queries.filter((q) => /^update/.test(q.sql.trim()));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.sql).toMatch(/update public\.packaging_versions set state = 'previous_in_circulation'.* where variant_id = \? and state = 'current'/);
    expect(queries.some((q) => /retired|archived|^delete/.test(q.sql))).toBe(false);
    expect(inserted("packaging_versions")[0]?.values).toEqual(["30000000-0000-4000-8000-000000000001", "2027 redesign", "NG", null]);
    expect(inserted("packaging_versions")[0]?.sql).toMatch(/'current'/);
    expect(inserted("genuine_references")[0]?.sql).toMatch(/'pending'/);
    expect(inserted("reference_assets")).toHaveLength(4);
  });

  it("refuses an incomplete set of photos before changing anything", async () => {
    const { addUpdatedVersion } = await import("@/app/admin/actions");
    const fd = versionForm();
    grant(fd, "front");
    expect(decodeURIComponent(await outcome(addUpdatedVersion(fd)))).toContain("Back photo is required.");
    expect(queries).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- Intelligence actions (same mocked DB/storage)
const iform = (fields: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, v); return fd; };
const VARIANT = "30000000-0000-4000-8000-000000000001";
const ORIGINAL = "70000000-0000-4000-8000-000000000001";
const CLUSTER = "80000000-0000-4000-8000-000000000001";
const dec = async (p: Promise<unknown>) => decodeURIComponent(await outcome(p));
const base = { variantId: VARIANT, title: "Incorrect logo spacing", description: "Letters closer together than genuine" };

describe("+ Add counterfeit evidence", () => {
  beforeEach(() => { queries.length = 0; puts.length = 0; objects.clear(); });

  it("records a physical sample as Reported, with its source and photos — no link or repost recorded", async () => {
    const { createPattern } = await import("@/app/admin/actions");
    const fd = iform({ ...base, evidenceSource: "physical_sample", sourceUrl: "https://example.com/x", originalSourceId: ORIGINAL });
    // Photos were uploaded one by one beforehand; the form carries only their counterfeit-evidence grants.
    const a = staged("counterfeit"), b = staged("counterfeit");
    fd.set("evidence_1", a.token); fd.set("evidence_3", b.token); // gaps are fine
    expect(await dec(createPattern(fd))).toContain("ok=Evidence recorded as Reported");
    const pattern = queries.find((q) => /insert into public\.counterfeit_patterns/.test(q.sql));
    expect(pattern?.sql).not.toMatch(/status/); // the table default (Reported) applies — never set here
    expect(queries.find((q) => /counterfeit_pattern_features/.test(q.sql))?.values).toEqual([REF_ID, { json: "physical_sample" }]);
    expect(queries.some((q) => /public_intelligence_sources|counterfeit_reports/.test(q.sql))).toBe(false); // URL ignored for a physical sample
    expect(queries.filter((q) => /insert into public\.counterfeit_pattern_assets/.test(q.sql)).map((q) => q.values[1])).toEqual([a.final, b.final]);
    expect(objects.has(`counterfeit-assets:${a.final}`) && objects.has(`counterfeit-assets:${b.final}`)).toBe(true); // attached copies
    expect(objects.has(`counterfeit-assets:${a.path}`)).toBe(false); // staged originals removed after the save
    expect([...objects.keys()].some((k) => /^reference-(assets|provenance):/.test(k) && !k.includes("staging/"))).toBe(false); // never the reference buckets
    expect(puts).toHaveLength(0); // saving moves no image bytes through the form
    expect(queries.some((q) => /^update/.test(q.sql.trim()))).toBe(false);
  });

  it("links an online repost to its original so it isn't independent evidence", async () => {
    const { createPattern } = await import("@/app/admin/actions");
    await dec(createPattern(iform({ ...base, evidenceSource: "social_media", sourceUrl: "https://x.com/post/1", originalSourceId: ORIGINAL })));
    const src = queries.find((q) => /insert into public\.public_intelligence_sources/.test(q.sql));
    expect(src?.values).toEqual(["Social media", "https://x.com/post/1", ORIGINAL]);
    expect(queries.find((q) => /insert into public\.counterfeit_reports/.test(q.sql))?.values).toContain("Repost of an existing source (not independent evidence)");
  });

  it("refuses missing source, bad links and non-image files before touching the database", async () => {
    const { createPattern } = await import("@/app/admin/actions");
    expect(await dec(createPattern(iform(base)))).toContain("error=Choose where the evidence came from.");
    expect(await dec(createPattern(iform({ ...base, evidenceSource: "manufacturer", sourceUrl: "not a link" })))).toContain("error=Enter a valid source link");
    // A photo file sent inside the form itself is refused: photos are only ever uploaded one by one.
    const fd = iform({ ...base, evidenceSource: "physical_sample" });
    fd.append("evidencePhotos", new File([JPEG as BlobPart], "x.jpg", { type: "image/jpeg" }));
    expect(await dec(createPattern(fd))).toContain("error=Photos must be uploaded before saving.");
    const many = iform({ ...base, evidenceSource: "physical_sample" });
    for (let i = 1; i <= 5; i++) many.set(`evidence_${i}`, staged("counterfeit").token);
    expect(await dec(createPattern(many))).toContain("error=Add up to 4 photos.");
    expect(queries.some((q) => /^insert/.test(q.sql.trim()))).toBe(false);
  });
});

describe("Promote to pattern (unchanged)", () => {
  beforeEach(() => { queries.length = 0; });
  it("creates a pattern Under review — never Confirmed — and links the scan evidence", async () => {
    const { resolveCluster } = await import("@/app/admin/actions");
    expect(await dec(resolveCluster(iform({ id: CLUSTER, action: "promote" })))).toContain("/admin/intelligence?ok=Promoted to a pattern Under Review");
    const insert = queries.find((q) => /insert into public\.counterfeit_patterns/.test(q.sql));
    expect(insert?.sql).toMatch(/'under_review'/);
    expect(insert?.values).toContain("Logo position repeatedly different"); // plain title, not the raw signature
    expect(queries.some((q) => /confirmed|corroborated/.test(q.sql))).toBe(false);
    expect(queries.find((q) => /insert into public\.counterfeit_reports/.test(q.sql))?.values).toContain(CLUSTER);
  });
});

// ---------------------------------------------------------------- per-image upload endpoints (same mocked storage)
let routeStaff: { userId: string; isAdmin: boolean; isReviewer: boolean; email: null } | null = null;
let sameOrigin = true;
vi.mock("@/lib/server/admin-api", () => ({ requireStaffApi: async () => routeStaff }));
vi.mock("@/lib/server/http", () => ({
  assertSameOrigin: async () => sameOrigin,
  limit: async () => true,
  json: (d: unknown, status = 200) => Response.json(d, { status }),
  fail: (status: number, error: string, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status })
}));
const asStaff = { userId: STAFF, isAdmin: false, isReviewer: true, email: null };
const post = (body: unknown) => new Request("http://localhost/api/admin/uploads", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

/** Runs the browser's three steps for one photo against the real route handlers. */
async function uploadPhoto(use: "reference" | "provenance" | "counterfeit", view: string | undefined, bytes: Uint8Array) {
  const start = await import("@/app/api/admin/uploads/route");
  const local = await import("@/app/api/admin/uploads/local/route");
  const complete = await import("@/app/api/admin/uploads/complete/route");
  const s = await start.POST(post({ use, view, type: "image/jpeg", size: bytes.length }));
  const st = (await s.json()) as { token: string; upload: { url: string; method: string; headers: Record<string, string> } };
  const put = await local.PUT(new Request(`http://localhost${st.upload.url}`, { method: "PUT", body: bytes as BlobPart, headers: st.upload.headers }));
  const done = await complete.POST(post({ token: st.token }));
  return { start: s, startBody: st, put, done, doneBody: (await done.json()) as { token?: string; message?: string; bytes?: number } };
}

describe("per-image uploads (no large multipart form)", () => {
  beforeEach(() => { routeStaff = asStaff; sameOrigin = true; puts.length = 0; objects.clear(); queries.length = 0; });

  it("each photo is its own small request; the server re-encodes it and returns a grant for exactly that slot", async () => {
    const r = await uploadPhoto("reference", "batch_expiry", JPEG);
    expect(r.start.status).toBe(200);
    expect(r.startBody.upload.method).toBe("PUT");
    expect(r.put.status).toBe(201);
    expect(r.done.status).toBe(200);
    const g = verify(r.doneBody.token ?? "");
    expect(g).toMatchObject({ use: "reference", view: "batch_expiry" });
    expect(g?.path.startsWith(`staging/${STAFF}/`)).toBe(true); // unattached until a save copies it out of staging/
    expect(objects.has(`reference-assets:${g?.path}`)).toBe(true); // processed copy kept, private bucket
    expect(verifyGrant(r.startBody.token, SECRET, { t: "raw", staffId: STAFF })).not.toBeNull();
    const rawPath = verifyGrant(r.startBody.token, SECRET, { t: "raw", staffId: STAFF })?.p;
    expect(objects.has(`reference-assets:${rawPath}`)).toBe(false); // raw bytes never kept
    expect([...objects.keys()]).toEqual([`reference-assets:${g?.path}`]);
  });

  it("proof of purchase goes to its own bucket and can't come back as a comparison photo", async () => {
    const r = await uploadPhoto("provenance", undefined, JPEG);
    const g = verify(r.doneBody.token ?? "");
    expect(g?.use).toBe("provenance");
    expect(objects.has(`reference-provenance:${g?.path}`)).toBe(true);
    expect([...objects.keys()].some((k) => k.startsWith("reference-assets:"))).toBe(false);
  });

  it("a failed photo is reported for that slot only, and retrying just that photo works", async () => {
    const bad = await uploadPhoto("reference", "back", new TextEncoder().encode("GIF89a not allowed"));
    expect(bad.done.status).toBe(415);
    expect(bad.doneBody.message).toBe("Back: use a JPEG, PNG or WebP image.");
    expect(bad.doneBody.token).toBeUndefined();
    const front = await uploadPhoto("reference", "front", JPEG); // other slots unaffected
    expect(front.done.status).toBe(200);
    const retry = await uploadPhoto("reference", "back", JPEG);
    expect(retry.done.status).toBe(200);
    expect(verify(retry.doneBody.token ?? "")?.view).toBe("back");
  });

  it("a photo whose upload never arrived can't be completed (nothing appears uploaded)", async () => {
    const start = await import("@/app/api/admin/uploads/route");
    const complete = await import("@/app/api/admin/uploads/complete/route");
    const st = (await (await start.POST(post({ use: "reference", view: "front", type: "image/jpeg", size: 100 }))).json()) as { token: string };
    const done = await complete.POST(post({ token: st.token }));
    expect(done.status).toBe(409);
    expect(((await done.json()) as { message: string }).message).toBe("Front: the upload didn't finish. Try again.");
  });

  it("refuses non-staff, cross-origin, unknown slots, wrong types and oversize files before anything is stored", async () => {
    const start = await import("@/app/api/admin/uploads/route");
    routeStaff = null;
    expect((await start.POST(post({ use: "reference", view: "front", type: "image/jpeg", size: 100 }))).status).toBe(401);
    routeStaff = asStaff; sameOrigin = false;
    expect((await start.POST(post({ use: "reference", view: "front", type: "image/jpeg", size: 100 }))).status).toBe(403);
    sameOrigin = true;
    expect((await start.POST(post({ use: "reference", view: "receipt", type: "image/jpeg", size: 100 }))).status).toBe(400);
    expect((await start.POST(post({ use: "scan", type: "image/jpeg", size: 100 }))).status).toBe(400);
    expect((await start.POST(post({ use: "reference", view: "front", type: "image/svg+xml", size: 100 }))).status).toBe(415);
    expect((await start.POST(post({ use: "reference", view: "front", type: "image/jpeg", size: MAX_UPLOAD_BYTES + 1 }))).status).toBe(413);
    expect(objects.size).toBe(0);
  });

  it("another staff member's grant, a non-staff session or a replay can't write or finish an upload", async () => {
    const start = await import("@/app/api/admin/uploads/route");
    const local = await import("@/app/api/admin/uploads/local/route");
    const complete = await import("@/app/api/admin/uploads/complete/route");
    const st = (await (await start.POST(post({ use: "reference", view: "front", type: "image/jpeg", size: JPEG.length }))).json()) as { token: string; upload: { url: string } };
    routeStaff = { ...asStaff, userId: OTHER_STAFF };
    expect((await local.PUT(new Request(`http://localhost${st.upload.url}`, { method: "PUT", body: JPEG as BlobPart }))).status).toBe(403);
    routeStaff = null;
    expect((await local.PUT(new Request(`http://localhost${st.upload.url}`, { method: "PUT", body: JPEG as BlobPart }))).status).toBe(401);
    expect((await complete.POST(post({ token: st.token }))).status).toBe(401);
    routeStaff = asStaff;
    expect((await local.PUT(new Request(`http://localhost${st.upload.url}`, { method: "PUT", body: JPEG as BlobPart }))).status).toBe(201);
    // Write-once: the same grant can't overwrite what was uploaded.
    expect((await local.PUT(new Request(`http://localhost${st.upload.url}`, { method: "PUT", body: PNG as BlobPart }))).status).toBe(409);
    expect((await complete.POST(post({ token: st.token }))).status).toBe(200);
    expect((await complete.POST(post({ token: st.token }))).status).toBe(409); // replay: the raw upload is gone
  });

  it("an oversize body is refused by the upload route itself", async () => {
    const start = await import("@/app/api/admin/uploads/route");
    const local = await import("@/app/api/admin/uploads/local/route");
    const st = (await (await start.POST(post({ use: "reference", view: "front", type: "image/jpeg", size: 100 }))).json()) as { upload: { url: string } };
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    expect((await local.PUT(new Request(`http://localhost${st.upload.url}`, { method: "PUT", body: big as BlobPart }))).status).toBe(413);
  });

  it("end to end: uploaded grants create the reference; a photo already attached can't be reused", async () => {
    const { createReference } = await import("@/app/admin/actions");
    const fd = baseForm();
    for (const v of PRIMARY4) fd.set(uploadField(v), (await uploadPhoto("reference", v, JPEG)).doneBody.token ?? "");
    queries.length = 0;
    expect(await outcome(createReference(fd))).toMatch(/\?ok=Reference%20added%20as%20Pending/);
    const inserted = queries.filter((q) => /insert into public\.reference_assets/.test(q.sql));
    expect(inserted.map((q) => q.values[2])).toEqual(["front", "back", "barcode", "batch_expiry"]);
    // The same grants submitted again (e.g. for another product) are refused: nothing is moved between references.
    for (const q of inserted) attachedPaths.add(String(q.values[1]));
    queries.length = 0;
    expect(decodeURIComponent(await outcome(createReference(fd)))).toContain("error=A photo here was already used for another reference. Upload it again.");
    expect(queries.some((q) => /^insert/.test(q.sql.trim()))).toBe(false);
    attachedPaths.clear();
  });
});

// ---------------------------------------------------------------- counterfeit evidence vs reference / provenance isolation
describe("upload kinds can never stand in for each other", () => {
  beforeEach(() => { routeStaff = asStaff; sameOrigin = true; objects.clear(); queries.length = 0; puts.length = 0; });

  it("counterfeit-evidence photos upload one by one into their own bucket, and a failed one is retried alone", async () => {
    const ok1 = await uploadPhoto("counterfeit", undefined, JPEG);
    const bad = await uploadPhoto("counterfeit", undefined, new TextEncoder().encode("not an image"));
    const ok2 = await uploadPhoto("counterfeit", undefined, JPEG);
    expect([ok1.done.status, bad.done.status, ok2.done.status]).toEqual([200, 415, 200]);
    expect(bad.doneBody.message).toBe("Evidence photo: use a JPEG, PNG or WebP image.");
    const retry = await uploadPhoto("counterfeit", undefined, JPEG);
    expect(retry.done.status).toBe(200);
    for (const r of [ok1, ok2, retry]) {
      const g = verify(r.doneBody.token ?? "");
      expect(g?.use).toBe("counterfeit");
      expect(objects.has(`counterfeit-assets:${g?.path}`)).toBe(true);
    }
    expect([...objects.keys()].every((k) => k.startsWith("counterfeit-assets:"))).toBe(true);
    // A counterfeit upload can't name a view (it is never a comparison slot).
    const start = await import("@/app/api/admin/uploads/route");
    const st = (await (await start.POST(post({ use: "counterfeit", view: "front", type: "image/jpeg", size: 10 }))).json()) as { token: string };
    expect(verifyGrant(st.token, SECRET, { t: "raw", staffId: STAFF })?.view).toBeUndefined();
  });

  it("a counterfeit-evidence grant can't fill a genuine-reference slot or the proof-of-purchase slot", () => {
    const asView = buildReferenceUploads(fieldsFor(["back", "barcode", "batch_expiry"], [[uploadField("front"), readyGrant("counterfeit")]]), undefined, verify);
    expect(asView.ok).toBe(false);
    if (!asView.ok) expect(asView.errors).toEqual(["Front photo: upload it again (the upload expired or isn't valid)."]);
    const asProof = buildReferenceUploads(fieldsFor(REQUIRED_VIEWS, [[PROVENANCE_UPLOAD_FIELD, readyGrant("counterfeit")]]), "receipt", verify);
    expect(asProof.ok).toBe(false);
    // A forged counterfeit grant that claims a view is refused outright.
    expect(verify(readyGrant("counterfeit", "front"))).toBeNull();
  });

  it("genuine-reference and proof-of-purchase grants can't be recorded as counterfeit evidence", async () => {
    const { createPattern } = await import("@/app/admin/actions");
    for (const u of [staged("reference", "front"), staged("provenance")]) {
      queries.length = 0;
      const fd = iform({ ...base, evidenceSource: "physical_sample", evidence_1: u.token });
      expect(await dec(createPattern(fd))).toContain("error=Photo 1: upload it again");
      expect(queries.some((q) => /^insert/.test(q.sql.trim()))).toBe(false);
    }
    const { buildEvidenceUploads } = await import("@/lib/intelligence/evidence-uploads");
    const fd = new FormData();
    fd.set("evidence_2", readyGrant("counterfeit"));
    expect(buildEvidenceUploads(fd, verify)).toMatchObject({ ok: true });
    fd.set("evidence_1", readyGrant("reference", "front"));
    expect(buildEvidenceUploads(fd, verify)).toMatchObject({ ok: false });
  });

  it("a manually recorded counterfeit photo starts Reported and never touches verification data", async () => {
    const { createPattern } = await import("@/app/admin/actions");
    const u = staged("counterfeit");
    await dec(createPattern(iform({ ...base, evidenceSource: "physical_sample", evidence_1: u.token })));
    expect(queries.find((q) => /insert into public\.counterfeit_patterns/.test(q.sql))?.sql).not.toMatch(/status|confirmed|corroborated/);
    expect(queries.some((q) => /reference_assets|genuine_references|verification_results/.test(q.sql))).toBe(false);
    expect(readFileSync("src/lib/server/scans.ts", "utf8")).not.toMatch(/counterfeit_pattern_assets|counterfeit-assets/);
  });
});

// ---------------------------------------------------------------- abandoned-upload cleanup
describe("cleanup of uploads that were never saved", () => {
  const HOUR = 3_600_000;
  const NOW = Date.UTC(2026, 10, 23, 12);
  const at = (bucket: string, path: string, ageHours: number) => { objects.set(`${bucket}:${path}`, JPEG); created.set(`${bucket}:${path}`, NOW - ageHours * HOUR); };
  beforeEach(() => { objects.clear(); created.clear(); attachedPaths.clear(); queries.length = 0; delete envExtra.CRON_SECRET; delete process.env.DEMO_MODE; });

  it("waits longer than any grant can live (staging max age > ready + raw grant lifetimes), and the local script uses the same rule", async () => {
    const { STAGING_MAX_AGE_MS, READY_TTL_MS, RAW_TTL_MS } = await import("@/lib/references/upload-token");
    expect(STAGING_MAX_AGE_MS).toBeGreaterThanOrEqual(READY_TTL_MS + RAW_TTL_MS + 12 * HOUR);
    const script = readFileSync("scripts/purge-storage.ts", "utf8");
    expect(script).toMatch(new RegExp(`const STAGING_MAX_AGE_MS = 48 \\* 60 \\* 60 \\* 1000;`));
    expect(STAGING_MAX_AGE_MS).toBe(48 * HOUR);
    expect(script).toMatch(/rel\.startsWith\("staging\/"\) \? STAGING_MAX_AGE_MS/);
  });

  it("deletes only abandoned staging objects past the window; fresh ones, attached assets and referenced paths are kept", async () => {
    const { cleanupStagingUploads } = await import("@/lib/server/upload-cleanup");
    const old = `staging/${STAFF}/${randomUUID()}.jpg`;
    const oldProv = `staging/${STAFF}/${randomUUID()}.jpg`;
    const oldEvidence = `staging/${OTHER_STAFF}/${randomUUID()}.png`; // an old raw upload that never finished
    const fresh = `staging/${STAFF}/${randomUUID()}.jpg`;
    const boundary = `staging/${STAFF}/${randomUUID()}.jpg`;
    const referenced = `staging/${STAFF}/${randomUUID()}.jpg`;
    const attached = `${STAFF}/${randomUUID()}.jpg`;
    at("reference-assets", old, 49);
    at("reference-provenance", oldProv, 72);
    at("counterfeit-assets", oldEvidence, 100);
    at("reference-assets", fresh, 1);
    at("reference-assets", boundary, 47.9); // a grant issued 24 h ago has expired, but we still wait for the full window
    at("reference-assets", referenced, 200); attachedPaths.add(referenced); // a row points at it: never deleted
    at("reference-assets", attached, 1000); // attached assets live outside staging/: never even considered
    at("counterfeit-assets", `${STAFF}/${randomUUID()}.jpg`, 1000);
    at("reference-provenance", `${STAFF}/${randomUUID()}.jpg`, 1000);

    const counts = await cleanupStagingUploads({ now: NOW });
    expect(counts["reference-assets"]).toEqual({ scanned: 4, expired: 2, keptAttached: 1, deleted: 1 });
    expect(counts["reference-provenance"]).toEqual({ scanned: 1, expired: 1, keptAttached: 0, deleted: 1 });
    expect(counts["counterfeit-assets"]).toEqual({ scanned: 1, expired: 1, keptAttached: 0, deleted: 1 });
    for (const [b, p] of [["reference-assets", old], ["reference-provenance", oldProv], ["counterfeit-assets", oldEvidence]]) expect(objects.has(`${b}:${p}`)).toBe(false);
    for (const p of [fresh, boundary, referenced, attached]) expect(objects.has(`reference-assets:${p}`)).toBe(true);
    expect([...objects.keys()].filter((k) => !k.includes(":staging/"))).toHaveLength(3); // every attached asset untouched
  });

  it("is idempotent, and a dry run changes nothing", async () => {
    const { cleanupStagingUploads } = await import("@/lib/server/upload-cleanup");
    at("reference-assets", `staging/${STAFF}/${randomUUID()}.jpg`, 60);
    expect((await cleanupStagingUploads({ now: NOW, dryRun: true }))["reference-assets"]).toEqual({ scanned: 1, expired: 1, keptAttached: 0, deleted: 0 });
    expect(objects.size).toBe(1);
    expect((await cleanupStagingUploads({ now: NOW }))["reference-assets"].deleted).toBe(1);
    const again = await cleanupStagingUploads({ now: NOW });
    expect(again["reference-assets"]).toEqual({ scanned: 0, expired: 0, keptAttached: 0, deleted: 0 });
  });

  it("the scheduled route fails closed: no secret, a wrong secret, or demo mode → 404 and nothing deleted", async () => {
    const route = await import("@/app/api/internal/storage-cleanup/route");
    at("reference-assets", `staging/${STAFF}/${randomUUID()}.jpg`, 60);
    const call = (auth?: string) => route.GET(new Request("http://localhost/api/internal/storage-cleanup", auth ? { headers: { authorization: auth } } : {}));
    expect((await call("Bearer anything")).status).toBe(404); // CRON_SECRET not configured
    envExtra.CRON_SECRET = "cron-secret-cron-secret-cron-secret-0123";
    expect((await call()).status).toBe(404);
    expect((await call("Bearer wrong-secret")).status).toBe(404);
    expect((await call(envExtra.CRON_SECRET)).status).toBe(404); // must be the exact Bearer form
    process.env.DEMO_MODE = "true";
    expect((await call(`Bearer ${envExtra.CRON_SECRET}`)).status).toBe(404);
    delete process.env.DEMO_MODE;
    expect(objects.size).toBe(1);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const ok = await call(`Bearer ${envExtra.CRON_SECRET}`);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { counts: Record<string, { deleted: number }> };
    expect(body.counts["reference-assets"]?.deleted).toBe(1);
    // Logs and response carry counts only — no paths, no secret.
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).not.toMatch(/staging\/|cron-secret/);
    expect(JSON.stringify(body)).not.toMatch(/staging\/|cron-secret/);
    log.mockRestore();
  });
});

// ---------------------------------------------------------------- simplified product / reference form
describe("simplified form: optional batch details and source, required photos unchanged", () => {
  beforeEach(() => { queries.length = 0; puts.length = 0; objects.clear(); duplicateVariant = []; existingManufacturer = []; currentSource = []; });
  const minimalForm = () => {
    const fd = new FormData();
    fd.set("productName", "Nivea Nourishing Body Lotion 400 ml");
    fd.set("category", "personal_care");
    fd.set("manufacturer", "Beiersdorf");
    // No batch / lot, no dates, no source, no source type, no proof of purchase.
    return fd;
  };

  it("saves with blank batch / lot, manufacture date, expiry date, source, source type and no proof of purchase", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    const fd = minimalForm();
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    expect(decodeURIComponent(await outcome(addProduct(fd)))).toMatch(/^\/admin\/variants\/[0-9a-f-]{36}\?ok=Product saved/);
    // A blank source is recorded as "Other · Not recorded" — an untrusted tier, so nothing becomes trusted by default.
    expect(inserted("reference_sources")[0]?.values).toEqual(["other", "Not recorded", null, null, null]);
    const ref = inserted("genuine_references")[0];
    expect(ref?.sql).toMatch(/'pending'/);
    expect(ref?.values.slice(-3)).toEqual([null, null, null]); // batch_lot, manufactured_on, expires_on left empty
    expect(inserted("reference_provenance_assets")).toHaveLength(0);
    expect(inserted("reference_assets").map((q) => q.values[2])).toEqual(["front", "back"]); // front + back only is enough
  });

  it("keeps typed batch details and source when they are given", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    const fd = minimalForm();
    fd.set("batchLot", "NV2611"); fd.set("manufacturedOn", "2026-01-10"); fd.set("expiresOn", "2028-01-31");
    fd.set("sourceName", "Shoprite Lekki"); fd.set("sourceType", "internal_verified");
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    await outcome(addProduct(fd));
    expect(inserted("reference_sources")[0]?.values.slice(0, 2)).toEqual(["internal_verified", "Shoprite Lekki"]);
    expect(inserted("genuine_references")[0]?.values.slice(-3)).toEqual(["NV2611", "2026-01-10", "2028-01-31"]);
  });

  it("photos: Front and Back are required to save; Barcode and Batch / expiry are optional but kept when supplied", async () => {
    const { addProduct, addUpdatedVersion, createReference } = await import("@/app/admin/actions");
    const tryAdd = async (views: readonly ReferenceView[]) => {
      queries.length = 0;
      const fd = minimalForm();
      for (const v of views) grant(fd, v);
      return { url: decodeURIComponent(await outcome(addProduct(fd))), views: inserted("reference_assets").map((q) => q.values[2]) };
    };
    // Front missing / Back missing → rejected before anything is saved.
    const noFront = await tryAdd(["back", "barcode", "batch_expiry"]);
    expect(noFront.url).toContain("error=Front photo is required.");
    expect(noFront.views).toEqual([]);
    const noBack = await tryAdd(["front", "barcode", "batch_expiry"]);
    expect(noBack.url).toContain("error=Back photo is required.");
    // Front + Back only, Barcode missing, Batch / expiry missing → saved.
    for (const views of [["front", "back"], ["front", "back", "batch_expiry"], ["front", "back", "barcode"]] as const) {
      const r = await tryAdd(views);
      expect(r.url, views.join("+")).toMatch(/\?ok=Product saved/);
      expect(r.views).toEqual([...views]);
    }
    // Barcode + Batch / expiry still saved, under their own views, when supplied.
    const all = await tryAdd(PRIMARY4);
    expect(all.views).toEqual(["front", "back", "barcode", "batch_expiry"]);
    // Same rule for adding a reference and for an updated packaging version.
    const ref = baseForm();
    for (const v of ["front", "back"] as const) grant(ref, v);
    expect(await outcome(createReference(ref))).toMatch(/\?ok=Reference%20added%20as%20Pending/);
    const refNoBack = baseForm(); grant(refNoBack, "front");
    expect(decodeURIComponent(await outcome(createReference(refNoBack)))).toContain("error=Back photo is required.");
    const ver = new FormData(); ver.set("variantId", "30000000-0000-4000-8000-000000000001"); ver.set("versionLabel", "2027 redesign");
    for (const v of ["front", "back"] as const) grant(ver, v);
    expect(decodeURIComponent(await outcome(addUpdatedVersion(ver)))).toContain("ok=Updated version added");
  });

  it("manufacturer is plain text: an existing one is reused (any case or spacing), never duplicated", async () => {
    const { addProduct } = await import("@/app/admin/actions");
    existingManufacturer = [{ id: "a1000000-0000-4000-8000-000000000001" }];
    const fd = minimalForm(); fd.set("manufacturer", "  BEIERSDORF  ");
    for (const v of REQUIRED_VIEWS) grant(fd, v);
    await outcome(addProduct(fd));
    const lookup = queries.find((q) => /select id from public\.manufacturers where/.test(q.sql));
    expect(lookup?.sql).toMatch(/lower\(regexp_replace\(btrim\(name\), '\\s\+', ' ', 'g'\)\) = lower\(\?\)/);
    expect(lookup?.values).toEqual(["BEIERSDORF"]);
    expect(inserted("manufacturers")).toHaveLength(0);
    expect(inserted("products")[0]?.values[0]).toBe("a1000000-0000-4000-8000-000000000001");
    // A new name creates one manufacturer.
    queries.length = 0; existingManufacturer = [];
    const fresh = minimalForm(); fresh.set("manufacturer", "New Maker Ltd");
    for (const v of REQUIRED_VIEWS) grant(fresh, v);
    await outcome(addProduct(fresh));
    expect(inserted("manufacturers").map((q) => q.values)).toEqual([["New Maker Ltd"]]);
  });
});

describe("verifying a reference saved without a trusted source", () => {
  beforeEach(() => { queries.length = 0; currentSource = []; assetViews = ["front", "back", "barcode", "batch_expiry"]; });
  const verifyWith = (extra: Record<string, string>) => {
    const fd = new FormData();
    fd.set("id", REF_ID); fd.set("back", "/admin/references"); fd.set("to", "verified"); fd.set("method", "Bought sealed and inspected");
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  };

  it("records the stated trusted source in the same update (the database still checks the tier)", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    currentSource = [{ source_type: "other" }];
    expect(await outcome(reviewReference(verifyWith({ sourceType: "internal_verified", sourceName: "Shoprite Lekki" })))).toContain("ok=");
    expect(queries.find((q) => /insert into public\.reference_sources/.test(q.sql))?.values).toEqual(["internal_verified", "Shoprite Lekki"]);
    const upd = queries.find((q) => /update public\.genuine_references set source_id = \?, status = 'verified'/.test(q.sql));
    expect(upd?.values).toEqual([REF_ID, STAFF, "Bought sealed and inspected", REF_ID]);
  });

  it("only trusted source types can be stated, and an already-trusted source is never replaced", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    currentSource = [{ source_type: "other" }];
    expect(decodeURIComponent(await outcome(reviewReference(verifyWith({ sourceType: "social_media" }))))).toContain("error=Choose a trusted source to verify this reference.");
    expect(queries.some((q) => /^insert|^update/.test(q.sql.trim()))).toBe(false);
    queries.length = 0; currentSource = [{ source_type: "manufacturer" }];
    await outcome(reviewReference(verifyWith({ sourceType: "internal_verified" })));
    expect(queries.some((q) => /insert into public\.reference_sources|source_id =/.test(q.sql))).toBe(false);
  });

  it("the completeness guard still runs first: an incomplete reference can't be verified even with a source", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    currentSource = [{ source_type: "other" }]; assetViews = ["back", "barcode", "batch_expiry"];
    expect(decodeURIComponent(await outcome(reviewReference(verifyWith({ sourceType: "internal_verified" }))))).toContain("Missing: Front.");
    expect(queries.some((q) => /^insert|^update/.test(q.sql.trim()))).toBe(false);
  });

  it("the trusted list matches the database's trust tiers", async () => {
    const { TRUSTED_SOURCES } = await import("@/lib/admin/presentation");
    const sqlText = readFileSync("supabase/migrations/20261121000001_core_schema.sql", "utf8");
    const trusted = [...sqlText.matchAll(/\('([a-z_]+)', \d, true\)/g)].map((m) => m[1]);
    expect([...TRUSTED_SOURCES].sort()).toEqual(trusted.sort());
  });
});

// ---------------------------------------------------------------- Product Requests: Done / Dismiss per product group
describe("Product Requests: group actions", () => {
  const req = (id: string, product: string, status = "unverified") =>
    ({ id, product_name: product, manufacturer_name: null, variant_id: null, status, created_at: new Date("2026-11-22T10:00:00Z") });
  const MYSTERY = ["c1000000-0000-4000-8000-000000000001", "c1000000-0000-4000-8000-000000000002", "c1000000-0000-4000-8000-000000000003"];
  const OTHER = "c2000000-0000-4000-8000-000000000001";
  const DONE_EARLIER = "c1000000-0000-4000-8000-000000000009";
  beforeEach(() => {
    queries.length = 0;
    requests.length = 0;
    requests.push(req(MYSTERY[0] ?? "", "Mystery Cream 50 ml"), req(MYSTERY[1] ?? "", "MYSTERY cream, 50 ml", "under_review"), req(MYSTERY[2] ?? "", "Mystery  Cream 50 ml"),
      req(OTHER, "Peak Milk 400g"), req(DONE_EARLIER, "Mystery Cream 50 ml", "actioned"));
  });
  const openGroups = async () => {
    const { asUser } = await import("@/lib/server/db");
    const { openRequestGroups } = await import("@/app/admin/queries");
    return asUser(STAFF, (tx) => openRequestGroups(tx as never));
  };
  const groupForm = (key: string, status: string) => { const fd = new FormData(); fd.set("key", key); fd.set("status", status); return fd; };

  it("Done closes every open request of that product (actioned); other products and old records are untouched", async () => {
    const { setRequestGroupStatus } = await import("@/app/admin/actions");
    const mystery = (await openGroups()).find((g) => g.name.startsWith("Mystery"));
    expect(mystery?.count).toBe(3);
    expect(await dec(setRequestGroupStatus(groupForm(mystery?.key ?? "", "actioned")))).toContain("ok=Mystery Cream 50 ml: 3 requests marked done.");
    const upd = queries.find((q) => /update public\.product_verification_requests/.test(q.sql));
    expect(upd?.sql).toMatch(/where id = any\(\?\) and status in \('unverified', 'under_review'\)/); // only open requests change
    expect(requests.filter((r) => MYSTERY.includes(r.id)).map((r) => r.status)).toEqual(["actioned", "actioned", "actioned"]);
    expect(requests.find((r) => r.id === OTHER)?.status).toBe("unverified");
    expect(requests.find((r) => r.id === DONE_EARLIER)?.status).toBe("actioned");
    expect(queries.some((q) => /delete/i.test(q.sql))).toBe(false); // records kept
    // Closed requests no longer appear as open demand (the same grouping feeds the page and Overview).
    expect((await openGroups()).map((g) => g.name)).toEqual(["Peak Milk 400g"]);
  });

  it("Dismiss closes the group's open requests as dismissed", async () => {
    const { setRequestGroupStatus } = await import("@/app/admin/actions");
    const peak = (await openGroups()).find((g) => g.name.startsWith("Peak"));
    expect(await dec(setRequestGroupStatus(groupForm(peak?.key ?? "", "dismissed")))).toContain("ok=Peak Milk 400g: 1 request dismissed.");
    expect(requests.find((r) => r.id === OTHER)?.status).toBe("dismissed");
    expect((await openGroups()).map((g) => g.name)).toEqual(["Mystery Cream 50 ml"]);
  });

  it("refuses an unknown or already-closed group and any other status, changing nothing", async () => {
    const { setRequestGroupStatus } = await import("@/app/admin/actions");
    expect(await dec(setRequestGroupStatus(groupForm("n:no such product", "actioned")))).toContain("error=Those requests are already closed.");
    await expect(setRequestGroupStatus(groupForm("n:mystery cream 50 ml", "unverified"))).rejects.toThrow();
    expect(queries.some((q) => /update public\.product_verification_requests/.test(q.sql))).toBe(false);
  });
});

// ---------------------------------------------------------------- Edit product / Enable-Disable / Delete
describe("Edit product", () => {
  const VID = "30000000-0000-4000-8000-000000000001";
  const RID = "6c000000-0000-4000-8000-000000000001";
  const OLD = (v: string) => `${RID}/${v === "front" ? "aaaaaaaa" : v === "back" ? "bbbbbbbb" : "cccccccc"}-0000-4000-8000-000000000001.jpg`;
  const ref = (status: string): EditRef => ({ id: RID, status, packaging_version_id: "40000000-0000-4000-8000-000000000001", source_type: "other", source_name: "Not recorded", batch_lot: null, manufactured_on: null, expires_on: null, region: "NG" });
  const editForm = () => {
    const fd = new FormData();
    fd.set("variantId", VID); fd.set("refId", RID);
    fd.set("productName", "Nivea Nourishing Body Lotion Plus 400 ml"); fd.set("brand", "Nivea"); fd.set("size", "400 ml");
    fd.set("category", "personal_care"); fd.set("manufacturer", "Beiersdorf"); fd.set("market", "NG");
    return fd;
  };
  beforeEach(() => {
    queries.length = 0; puts.length = 0; objects.clear(); duplicateVariant = []; existingManufacturer = [{ id: "a1000000-0000-4000-8000-000000000001" }];
    editAssets = ["front", "back"].map((v, i) => ({ id: `e${i}000000-0000-4000-8000-000000000001`, view: v, storage_path: OLD(v), bytes: 500 }));
    for (const a of editAssets) objects.set(`reference-assets:${a.storage_path}`, JPEG);
    editProofs = []; replacesRow = [];
  });

  it("updates product details in place and keeps a pending reference's unchanged photos (only the replaced view changes)", async () => {
    const { updateProduct } = await import("@/app/admin/actions");
    editRef = [ref("pending")];
    const fd = editForm();
    const newBack = grant(fd, "back"); // replace Back only
    const newBarcode = grant(fd, "barcode"); // add a missing optional view
    expect(decodeURIComponent(await outcome(updateProduct(fd)))).toContain(`/admin/variants/${VID}?ok=Product updated.`);
    expect(queries.find((q) => /^update public\.products set/.test(q.sql.trim()))?.values).toEqual(["a1000000-0000-4000-8000-000000000001", "Nivea", "Nourishing Body Lotion Plus", "personal_care", "20000000-0000-4000-8000-000000000001"]);
    expect(queries.find((q) => /^update public\.product_variants set net_content/.test(q.sql.trim()))?.values).toEqual(["400 ml", "NG", "Standard", VID]); // no variant name typed → "Standard"
    const assetUpdates = queries.filter((q) => /update public\.reference_assets set storage_path/.test(q.sql));
    expect(assetUpdates.map((q) => q.values)).toEqual([[newBack, 1234, "e1000000-0000-4000-8000-000000000001"]]); // only Back
    expect(inserted("reference_assets").map((q) => [q.values[1], q.values[2]])).toEqual([[newBarcode, "barcode"]]);
    expect(inserted("genuine_references")).toHaveLength(0); // same reference, still pending
    expect(objects.has(`reference-assets:${OLD("front")}`)).toBe(true); // unchanged photo untouched
    expect(objects.has(`reference-assets:${OLD("back")}`)).toBe(false); // replaced file removed after saving
  });

  it("a TRUSTED reference is never overwritten: photo changes create a new Pending reference (unchanged photos copied)", async () => {
    const { updateProduct } = await import("@/app/admin/actions");
    editRef = [ref("verified")];
    const fd = editForm();
    const newFront = grant(fd, "front");
    expect(decodeURIComponent(await outcome(updateProduct(fd)))).toContain("new reference to verify");
    expect(queries.some((q) => /update public\.reference_assets/.test(q.sql))).toBe(false); // trusted photos untouched
    expect(queries.some((q) => /update public\.genuine_references set status/.test(q.sql))).toBe(false); // not archived yet
    const nref = inserted("genuine_references")[0];
    expect(nref?.sql).toMatch(/'pending'/);
    const rows = inserted("reference_assets").map((q) => [q.values[2], q.values[1]]);
    expect(rows.map((r) => r[0])).toEqual(["front", "back"]);
    expect(rows[0]?.[1]).toBe(newFront);
    expect(String(rows[1]?.[1])).toMatch(new RegExp(`^${REF_ID}/[0-9a-f-]{36}\\.jpg$`)); // Back copied to a new path
    expect(objects.has(`reference-assets:${OLD("back")}`)).toBe(true); // the trusted reference keeps its file
    expect(queries.find((q) => /insert into public\.reference_feature_values/.test(q.sql))?.values).toEqual([REF_ID, { json: RID }]);
  });

  it("Phase 34: removing a saved optional photo never deletes anything — the reference is revised; Front/Back can't be removed", async () => {
    const { updateProduct } = await import("@/app/admin/actions");
    editAssets = [...editAssets, { id: "e2000000-0000-4000-8000-000000000001", view: "seal_cap", storage_path: OLD("seal_cap"), bytes: 500 }];
    objects.set(`reference-assets:${OLD("seal_cap")}`, JPEG);
    for (const status of ["pending", "verified"] as const) {
      queries.length = 0;
      editRef = [ref(status)];
      const fd = editForm(); fd.append("removePhoto", "seal_cap"); fd.append("removePhoto", "front"); // front: ignored
      const url = decodeURIComponent(await outcome(updateProduct(fd)));
      expect(url, status).toContain("ok=Product updated.");
      expect(queries.some((q) => /^\s*delete /i.test(q.sql)), status).toBe(false); // nothing stored is deleted
      expect(queries.some((q) => /update public\.reference_assets/.test(q.sql)), status).toBe(false);
      expect(inserted("reference_assets").map((q) => q.values[2]), status).toEqual(["front", "back"]); // seal not carried over
      const removedRec = queries.find((q) => /'removed_photos'/.test(q.sql));
      expect(JSON.stringify(removedRec?.values), status).toContain('"views":["seal_cap"]');
      const archived = queries.some((q) => /update public\.genuine_references set status = 'archived' where id = \?/.test(q.sql) && q.values.includes(RID));
      // A never-trusted capture is archived (kept in history); a TRUSTED one stays in use until the revision is verified.
      expect(archived, status).toBe(status === "pending");
      expect(objects.has(`reference-assets:${OLD("seal_cap")}`), status).toBe(true); // the stored photo itself is kept
    }
  });
  it("Phase 34: a removal request for a view that is also re-uploaded keeps the new photo (no revision needed)", async () => {
    const { updateProduct } = await import("@/app/admin/actions");
    editRef = [ref("pending")];
    const fd = editForm(); const newBack = grant(fd, "back"); fd.append("removePhoto", "back");
    expect(decodeURIComponent(await outcome(updateProduct(fd)))).toContain("ok=Product updated.");
    expect(inserted("genuine_references")).toHaveLength(0);
    expect(queries.filter((q) => /update public\.reference_assets set storage_path/.test(q.sql)).map((q) => q.values[0])).toEqual([newBack]);
  });

  it("batch / date corrections on a trusted reference apply in place (no new reference)", async () => {
    const { updateProduct } = await import("@/app/admin/actions");
    editRef = [ref("verified")];
    const fd = editForm(); fd.set("batchLot", "NV2611"); fd.set("expiresOn", "2028-01-31");
    await outcome(updateProduct(fd));
    expect(queries.find((q) => /update public\.genuine_references set batch_lot/.test(q.sql))?.values).toEqual(["NV2611", null, "2028-01-31", RID]);
    expect(inserted("genuine_references")).toHaveLength(0);
  });

  it("Front and Back stay required: an edit can't leave a reference without them", async () => {
    const { updateProduct } = await import("@/app/admin/actions");
    editRef = [ref("pending")];
    editAssets = editAssets.filter((a) => a.view === "front");
    expect(decodeURIComponent(await outcome(updateProduct(editForm())))).toContain("error=Back photo is required.");
    const fd = editForm(); grant(fd, "back");
    expect(decodeURIComponent(await outcome(updateProduct(fd)))).toContain("ok=Product updated.");
  });

  it("verifying the replacement archives the reference it replaces — in the same step, never before", async () => {
    const { reviewReference } = await import("@/app/admin/actions");
    assetViews = ["front", "back"]; currentSource = [];
    replacesRow = [{ old: RID }];
    const fd = new FormData(); fd.set("id", REF_ID); fd.set("back", `/admin/variants/${VID}`); fd.set("to", "verified"); fd.set("method", "Rechecked");
    expect(await outcome(reviewReference(fd))).toContain("ok=");
    const verify = queries.findIndex((q) => /update public\.genuine_references set status = 'verified'/.test(q.sql));
    const archive = queries.findIndex((q) => /update public\.genuine_references set status = 'archived' where id = \?/.test(q.sql));
    expect(verify).toBeGreaterThanOrEqual(0);
    expect(archive).toBeGreaterThan(verify);
    expect(queries[archive]?.values).toEqual([RID]);
  });
});

describe("scan availability and delete", () => {
  const VID = "30000000-0000-4000-8000-000000000001";
  beforeEach(() => { queries.length = 0; objects.clear(); });

  it("Disable / Enable flip product_variants.is_supported (no duplicate state) and can return to the Products table", async () => {
    const { setVariantSupported } = await import("@/app/admin/actions");
    const form = (supported: string) => { const fd = new FormData(); fd.set("id", VID); fd.set("supported", supported); fd.set("back", "/admin/catalogue"); return fd; };
    expect(decodeURIComponent(await outcome(setVariantSupported(form("false"))))).toContain("/admin/catalogue?ok=Scanning disabled.");
    expect(decodeURIComponent(await outcome(setVariantSupported(form("true"))))).toContain("/admin/catalogue?ok=Scanning enabled.");
    expect(queries.filter((q) => /update public\.product_variants set is_supported = \?/.test(q.sql)).map((q) => q.values[0])).toEqual([false, true]);
  });

  it("disabled products are excluded from new scan identification (the existing is_supported checks)", () => {
    const scans = readFileSync("src/lib/server/scans.ts", "utf8");
    expect(scans).toMatch(/return v\?\.is_supported \? \{ need: null, category: v\.category \} : \{ need: "identification"/);
    expect(scans).toMatch(/if \(!v\?\.is_supported\) return \{ identification: \{ status: "unsupported_product"/);
  });

  it("deletes an unused product through the guarded database function and removes its stored photos after commit", async () => {
    const { deleteProduct } = await import("@/app/admin/actions");
    const path = `${REF_ID}/aaaaaaaa-0000-4000-8000-000000000009.jpg`;
    objects.set(`reference-assets:${path}`, JPEG);
    deleteOutcome = { rows: [{ bucket: "reference-assets", storage_path: path }] };
    const fd = new FormData(); fd.set("variantId", VID);
    expect(decodeURIComponent(await outcome(deleteProduct(fd)))).toContain("/admin/catalogue?ok=Product deleted.");
    expect(queries.find((q) => /delete_unused_product_variant/.test(q.sql))?.values).toEqual([VID]);
    expect(queries.some((q) => /^delete /i.test(q.sql.trim()))).toBe(false); // no ad-hoc cascade in the app
    expect(objects.has(`reference-assets:${path}`)).toBe(false);
  });

  it("a product with history is refused with a short message and nothing is removed", async () => {
    const { deleteProduct } = await import("@/app/admin/actions");
    const path = `${REF_ID}/aaaaaaaa-0000-4000-8000-000000000008.jpg`;
    objects.set(`reference-assets:${path}`, JPEG);
    deleteOutcome = { error: "product_has_history" };
    const fd = new FormData(); fd.set("variantId", VID);
    expect(decodeURIComponent(await outcome(deleteProduct(fd)))).toContain("error=This product has scan or request history, so it can't be deleted. Disable it instead.");
    expect(objects.has(`reference-assets:${path}`)).toBe(true);
    deleteOutcome = { rows: [] };
  });

  it("only admins: the action requires an admin and the database function re-checks is_admin()", () => {
    const actions = readFileSync("src/app/admin/actions.ts", "utf8");
    expect(actions).toMatch(/export async function deleteProduct[\s\S]*?await run\(requireAdmin, "\/admin\/catalogue"/);
    const sqlText = readFileSync("supabase/migrations/20261123000010_safe_product_delete.sql", "utf8");
    expect(sqlText).toMatch(/if not public\.is_admin\(\) then\s+raise exception 'only an admin can delete a product'/);
    expect(sqlText).toMatch(/current_user not in \('authenticated', 'anon', 'service_role'\)/);
  });
});

// ---------------------------------------------------------------- reference ⇄ product consistency gate (Phase 31)
describe("verifying a reference requires a photo check without material conflicts", () => {
  const form = () => {
    const fd = new FormData();
    fd.set("id", REF_ID); fd.set("back", "/admin/references"); fd.set("to", "verified"); fd.set("method", "Bought sealed and inspected");
    return fd;
  };
  const verified = () => queries.some((q) => /update public\.genuine_references set status = 'verified'/.test(q.sql));
  beforeEach(() => { queries.length = 0; assetViews = ["front", "back"]; currentSource = [{ source_type: "internal_verified" }]; photoCheck.state = "ok"; aiState.state = "available"; });
  afterEach(() => { photoCheck.state = "ok"; aiState.state = "available"; });

  it("material conflict (e.g. 1 kg Vanilla photos for a 700 g Instant Milk variant) → refused, with what differs", async () => {
    photoCheck.state = "blocked";
    const url = await outcome((await import("@/app/admin/actions")).reviewReference(form()));
    expect(decodeURIComponent(url)).toContain("These photos don't match the product details. Size: The photos show 1 kg, the product is registered as 700 g.");
    expect(verified()).toBe(false);
  });
  it("never checked, or photos changed since → refused (no silent approval)", async () => {
    photoCheck.state = "none";
    expect(decodeURIComponent(await outcome((await import("@/app/admin/actions")).reviewReference(form())))).toContain("Check the photos against the product details, or confirm you compared every detail yourself.");
    photoCheck.state = "stale";
    expect(decodeURIComponent(await outcome((await import("@/app/admin/actions")).reviewReference(form())))).toContain("The photos changed since they were checked.");
    expect(verified()).toBe(false);
  });
  it("without a current AI reading, an explicitly confirmed manual comparison is accepted (AI limited, unavailable or simply not run) and recorded as manual", async () => {
    for (const state of ["limited", "unavailable", "paused", "available"]) {
      queries.length = 0;
      photoCheck.state = state === "paused" ? "stale" : "none";
      aiState.state = state;
      const fd = form(); fd.set("manualCheck", "confirmed");
      expect(await outcome((await import("@/app/admin/actions")).reviewReference(fd)), state).toContain("ok=");
      const rec = queries.find((q) => /'manual_consistency_check'/.test(q.sql));
      expect(rec, state).toBeTruthy();
      // The record says what happened: a manual comparison, no AI check used, and the AI state at the time.
      const json = JSON.stringify(rec?.values ?? []);
      expect(json).toContain('"method":"manual"');
      expect(json).toContain(`"aiService":"${state}"`);
      expect(json).toContain(`"aiCheck":"${state === "paused" ? "stale" : "none"}"`);
      expect(queries.some((q) => /'consistency_check'/.test(q.sql))).toBe(false); // never records an AI check
      expect(verified(), state).toBe(true);
    }
  });
  it("without confirmation nothing is verified, and a current conflicting reading still blocks even when confirmed", async () => {
    photoCheck.state = "none"; aiState.state = "limited";
    expect(decodeURIComponent(await outcome((await import("@/app/admin/actions")).reviewReference(form())))).toContain("confirm you compared every detail yourself");
    expect(verified()).toBe(false);
    photoCheck.state = "blocked";
    const fd = form(); fd.set("manualCheck", "confirmed");
    expect(decodeURIComponent(await outcome((await import("@/app/admin/actions")).reviewReference(fd)))).toContain("These photos don't match the product details.");
    expect(verified()).toBe(false);
  });
  it("consistent photos → verification stays a deliberate human action (the check itself never changes status)", async () => {
    expect(await outcome((await import("@/app/admin/actions")).reviewReference(form()))).toContain("ok=");
    expect(verified()).toBe(true);
    // Phase 34: recorded as an AI-ASSISTED review (never as a manual one), only together with the verification.
    const rec = queries.find((q) => /'review_method'/.test(q.sql));
    expect(JSON.stringify(rec?.values)).toContain('"method":"ai_assisted"');
    expect(queries.some((q) => /'manual_consistency_check'/.test(q.sql))).toBe(false);
  });
});
