import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A tiny next/headers stand-in: one cookie jar + request headers per test.
const jar = new Map<string, string>();
let reqHeaders: Record<string, string> = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined),
    set: (k: string, v: string) => void jar.set(k, v)
  }),
  headers: async () => ({ get: (k: string) => reqHeaders[k.toLowerCase()] ?? null })
}));

// Tripwires: in demo mode none of the real backend may be touched.
const touched: string[] = [];
const trip = (name: string) => () => { touched.push(name); throw new Error(`${name} must not be called in demo mode`); };
vi.mock("@/lib/server/env", () => ({ serverEnv: trip("serverEnv"), isProduction: trip("isProduction") }));
vi.mock("@/lib/server/db", () => ({ rateLimit: trip("rateLimit"), asService: trip("asService"), asUser: trip("asUser"), db: trip("db") }));
vi.mock("@/lib/server/storage", () => ({ storage: trip("storage") }));
vi.mock("@/lib/server/auth", () => ({ auth: trip("auth") }));
vi.mock("@/lib/server/ai", () => ({ ai: trip("ai"), aiProvider: trip("aiProvider") }));

const BACKEND = ["APP_ENV", "DATABASE_URL", "SESSION_SECRET", "AUTH_PROVIDER", "STORAGE_PROVIDER", "AI_PROVIDER", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "AI_PROVIDER_API_KEY", "AI_MODEL_ID"];
const saved: Record<string, string | undefined> = {};
const ORIGIN = "https://pova-demo.vercel.app";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(64).fill(1)]);
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ctxImg = (id: string, imageId: string) => ({ params: Promise.resolve({ id, imageId }) });
const upload = (scanId: string, bytes: Uint8Array = JPEG, extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("file", new Blob([bytes as BlobPart], { type: "image/jpeg" }));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return new Request(`${ORIGIN}/api/scans/${scanId}/images`, { method: "POST", body: form });
};

beforeEach(() => {
  for (const k of BACKEND) { saved[k] = process.env[k]; Reflect.deleteProperty(process.env, k); }
  process.env.DEMO_MODE = "true";
  jar.clear(); touched.length = 0;
  reqHeaders = { origin: ORIGIN, host: "pova-demo.vercel.app" };
});
afterEach(() => {
  for (const k of BACKEND) if (saved[k] === undefined) Reflect.deleteProperty(process.env, k); else process.env[k] = saved[k];
  delete process.env.DEMO_MODE;
});

describe("demo mode detection", () => {
  it("is explicit and never invokes strict env parsing", async () => {
    const { isDemoMode } = await import("@/lib/server/demo");
    expect(isDemoMode()).toBe(true);
    process.env.DEMO_MODE = "1"; expect(isDemoMode()).toBe(false); // only the exact value "true"
    delete process.env.DEMO_MODE; expect(isDemoMode()).toBe(false); // no silent fallback
    expect(touched).toEqual([]);
    const src = readFileSync("src/lib/server/demo.ts", "utf8") + readFileSync("src/lib/server/demo-routes.ts", "utf8");
    expect(src).not.toMatch(/from "\.\/(env|db|auth|storage|ai|scans|http)"|@\/lib\/server\/(env|db|auth|storage|ai|scans|http)"/);
  });
});

describe("demo API with every real backend variable absent", () => {
  it("session, create, three captures, status, analyze — no env/DB/auth/storage/AI touched", async () => {
    const session = await (await import("@/app/api/auth/session/route")).GET();
    expect(await session.json()).toEqual({ authenticated: false, demo: true });

    const created = await (await import("@/app/api/scans/route")).POST(new Request(`${ORIGIN}/api/scans`, { method: "POST" }));
    expect(created.status).toBe(201);
    const { scanId, authenticated, demo } = (await created.json()) as { scanId: string; authenticated: boolean; demo: boolean };
    expect(scanId).toMatch(UUID);
    expect({ authenticated, demo }).toEqual({ authenticated: false, demo: true });
    expect(jar.get("pova_demo")?.length ?? 0).toBeGreaterThan(0);

    const images = await import("@/app/api/scans/[id]/images/route");
    const steps: { sufficient: boolean; next: string | null; found: string[] }[] = [];
    let lastId = "";
    for (const hint of ["show_front", "show_back_label", "show_barcode"]) {
      const res = await images.POST(upload(scanId, JPEG, { hint }), ctx(scanId));
      expect(res.status).toBe(200);
      const p = (await res.json()) as { sufficient: boolean; next: { request: string } | null; images: { id: string; found: string[] }[]; lastImage: { id: string } };
      lastId = p.lastImage.id;
      steps.push({ sufficient: p.sufficient, next: p.next?.request ?? null, found: p.images.at(-1)?.found ?? [] });
    }
    expect(steps).toEqual([
      { sufficient: false, next: "show_back_label", found: ["product_identity", "packaging"] },
      { sufficient: false, next: "show_barcode", found: ["manufacturer"] },
      { sufficient: true, next: null, found: ["barcode"] }
    ]);
    expect(jar.get("pova_demo")?.length ?? 0).toBeLessThan(600); // metadata only, far below cookie limits

    const status = await (await import("@/app/api/scans/[id]/status/route")).GET(new Request(`${ORIGIN}/x`), ctx(scanId));
    expect(await status.json()).toEqual({ status: "capturing", stages: null });

    const analyzed = await (await import("@/app/api/scans/[id]/analyze/route")).POST(new Request(`${ORIGIN}/x`, { method: "POST" }), ctx(scanId));
    const body = (await analyzed.json()) as { status: string; stages: { key: string; status: string }[] };
    expect(body.status).toBe("completed");
    const { STAGE_KEYS } = await import("@/lib/scan/stages");
    expect(body.stages.map((s) => s.key)).toEqual([...STAGE_KEYS]);
    expect(body.stages.every((s) => s.status === "done")).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/%|genuine|counterfeit|fake|original/i);
    const after = await (await import("@/app/api/scans/[id]/status/route")).GET(new Request(`${ORIGIN}/x`), ctx(scanId));
    expect(((await after.json()) as { status: string }).status).toBe("completed");

    expect(lastId).toMatch(UUID);
    expect(touched).toEqual([]);
  });

  it("uploads are validated (type, size, ownership) and the bytes are not stored anywhere", async () => {
    const { POST: create } = await import("@/app/api/scans/route");
    const { scanId } = (await (await create(new Request(`${ORIGIN}/api/scans`, { method: "POST" }))).json()) as { scanId: string };
    const images = await import("@/app/api/scans/[id]/images/route");
    const text = new TextEncoder().encode("not an image");
    expect((await images.POST(upload(scanId, text), ctx(scanId))).status).toBe(400);
    expect((await images.POST(new Request(`${ORIGIN}/x`, { method: "POST", body: new FormData() }), ctx(scanId))).status).toBe(400);
    const other = "11111111-1111-4111-8111-111111111111";
    expect((await images.POST(upload(other), ctx(other))).status).toBe(404); // not this browser's demo scan
    expect((await images.POST(upload(scanId), ctx("not-a-uuid"))).status).toBe(404);
    reqHeaders = { origin: "https://evil.example", host: "pova-demo.vercel.app" };
    expect((await images.POST(upload(scanId), ctx(scanId))).status).toBe(403); // same-origin still enforced
    expect((await create(new Request(`${ORIGIN}/api/scans`, { method: "POST" }))).status).toBe(403);
    expect(touched).toEqual([]); // storage tripwire never fired
    const src = readFileSync("src/lib/server/demo-routes.ts", "utf8");
    expect(src).not.toMatch(/writeFile|fs\.|storage\(|put\(/);
  });

  it("remove and retake recalculate guidance backward and forward", async () => {
    const { scanId } = (await (await (await import("@/app/api/scans/route")).POST(new Request(`${ORIGIN}/api/scans`, { method: "POST" }))).json()) as { scanId: string };
    const images = await import("@/app/api/scans/[id]/images/route");
    const del = (await import("@/app/api/scans/[id]/images/[imageId]/route")).DELETE;
    type P = { sufficient: boolean; next: { request: string } | null; images: { id: string; found: string[] }[]; imageCount: number };
    const add = async (extra: Record<string, string> = {}) => (await (await images.POST(upload(scanId, JPEG, extra), ctx(scanId))).json()) as P;
    await add(); await add(); const full = await add();
    expect(full.sufficient).toBe(true);
    const back = full.images[1]?.id ?? "";
    const removed = (await (await del(new Request(`${ORIGIN}/x`, { method: "DELETE" }), ctxImg(scanId, back))).json()) as P;
    expect(removed.imageCount).toBe(2);
    expect(removed.sufficient).toBe(false);
    expect(removed.next?.request).toBe("show_manufacturer_details"); // manufacturer evidence went with the photo → asked for again
    const retaken = await add({ hint: "show_back_label" });
    expect(retaken.sufficient).toBe(true);
    expect(retaken.images.at(-1)?.found).toEqual(["manufacturer"]);
    // Replace keeps the count and the evidence.
    const front = retaken.images[0]?.id ?? "";
    const replaced = await add({ replaces: front });
    expect(replaced.imageCount).toBe(3);
    expect(replaced.sufficient).toBe(true);
    expect((await del(new Request(`${ORIGIN}/x`, { method: "DELETE" }), ctxImg(scanId, "22222222-2222-4222-8222-222222222222"))).status).toBe(404);
    // Analyze refuses until the evidence is complete again (same gate as production).
    await del(new Request(`${ORIGIN}/x`, { method: "DELETE" }), ctxImg(scanId, replaced.images.at(-1)?.id ?? ""));
    const gated = await (await import("@/app/api/scans/[id]/analyze/route")).POST(new Request(`${ORIGIN}/x`, { method: "POST" }), ctx(scanId));
    expect(gated.status).toBe(409);
    expect(touched).toEqual([]);
  });

  it("persistent actions are unavailable for demo scans", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    for (const mod of ["@/app/api/scans/[id]/report/route", "@/app/api/scans/[id]/request/route"] as const) {
      const r = await (await import(mod)).POST(new Request(`${ORIGIN}/x`, { method: "POST", body: new FormData() }), ctx(id));
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: "demo_mode" });
    }
    expect((await (await import("@/app/api/scans/[id]/result/route")).GET(new Request(`${ORIGIN}/x`), ctx(id))).status).toBe(403);
    expect(touched).toEqual([]);
  });
});

describe("demo scan metadata", () => {
  it("rejects tampered or oversized cookies and stays compact at the image cap", async () => {
    const { addDemoImage, decodeDemo, emptyDemo, encodeDemo, DEMO_MAX_IMAGES } = await import("@/lib/scan/demo");
    let s = emptyDemo("44444444-4444-4444-8444-444444444444");
    for (let k = 0; k < DEMO_MAX_IMAGES; k++) {
      const r = addDemoImage(s, crypto.randomUUID(), "show_front", null);
      if (!r.ok) throw new Error("add failed");
      s = r.state;
    }
    expect(addDemoImage(s, crypto.randomUUID(), null, null)).toEqual({ ok: false, reason: "too_many_images" });
    const enc = encodeDemo(s);
    expect(enc.length).toBeLessThan(1500);
    expect(decodeDemo(enc)).toEqual(s);
    expect(decodeDemo("not-base64-json")).toBeNull();
    expect(decodeDemo(Buffer.from(JSON.stringify(["x", 0, []])).toString("base64url"))).toBeNull();
    expect(decodeDemo(Buffer.from(JSON.stringify([s.id, 0, [["bad", 0, 0]]])).toString("base64url"))).toBeNull();
    expect(decodeDemo("a".repeat(5000))).toBeNull();
  });
});

describe("real (non-demo) mode stays strict", () => {
  it("serverEnv still refuses a missing backend configuration, even when DEMO_MODE is set", async () => {
    const real = await vi.importActual<typeof import("@/lib/server/env")>("@/lib/server/env");
    expect(() => real.serverEnv()).toThrow();
    delete process.env.DEMO_MODE;
    expect(() => real.serverEnv()).toThrow();
  });
});
