// AI request protection — end to end through the REAL server (production build) against a MOCKED Gemini network.
// No live Gemini quota is used. Each scenario restarts the server (the circuit breaker is per process) and counts
// exactly how many generation requests reached the "provider".
//
//   npm run build && npm run test:ai-protection
//
// Cross-platform (Windows/macOS/Linux): needs PostgreSQL reachable at TEST_DATABASE_URL (default
// postgres://postgres:postgres@127.0.0.1:5432) — it creates and drops its own disposable database "pova_ai_protect".
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import postgres from "postgres";
import sharp from "sharp";

const ROOT = process.cwd();
const BASE_DB = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432";
const DB = "pova_ai_protect";
const withDb = (db: string) => { const u = new URL(BASE_DB); u.pathname = `/${db}`; return u.toString(); };
const DB_URL = withDb(DB);
const STORAGE = path.join(".data", "ai-protect");
const MOCK_PORT = 3398;
const APP_PORT = 3303;
const APP = `http://127.0.0.1:${APP_PORT}`;
const KEY = `mock-key-${randomUUID()}`; // must never appear in logs or responses
const problems: string[] = [];
const check = (ok: boolean, msg: string) => { if (!ok) problems.push(msg); console.log(`${ok ? "  ok" : "  FAIL"} - ${msg}`); };

// ---------------------------------------------------------------- mock Gemini
type Mode = { models: number; generate: "ok" | number | "malformed-once" | "compare-503" | "compare-400"; retryAfter?: string };
/** Phase 36: what each comparison request carried (scan photo ids, empty images, schema bounds, size). */
const compareSeen: { scanIds: string[]; emptyImages: number; boundedSchema: boolean; bytes: number }[] = [];
let mode: Mode = { models: 200, generate: "ok" };
const calls = { models: 0, generate: 0, frame: 0, compare: 0, extract: 0 };
let malformedServed = false;

async function frameAnswer(b64: string) {
  // "Sees" the photo: the Demo Dairy back has a wide saturated blue band; the front has none.
  const { data } = await sharp(Buffer.from(b64, "base64")).resize(60, 80, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let blue = 0;
  for (let i = 0; i < data.length; i += 3) if ((data[i + 2] ?? 0) > (data[i] ?? 0) + 80) blue++;
  const back = blue / (data.length / 3) > 0.08;
  // Phase 36: a large magenta mark = a reflection over part of the label: the model reports glare but still reads
  // what is legible (a partially readable photo).
  let magenta = 0;
  for (let i = 0; i < data.length; i += 3) if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 0) < 70 && (data[i + 2] ?? 0) > 200) magenta++;
  const glare = magenta / (data.length / 3) > 0.15;
  if (glare) return back
    ? { issues: ["glare"], found: ["barcode", "manufacturer"], packagingType: "box_carton", packagingConfidence: "high", surfaces: [{ surface: "back", confidence: "high", visibility: "full" }],
        barcode: "6151100000017", observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml", manufacturer: "Demo Dairy Ltd" } }
    : { issues: ["glare"], found: ["product_identity", "packaging"], packagingType: "box_carton", packagingConfidence: "high", surfaces: [{ surface: "front", confidence: "high", visibility: "full" }],
        barcode: null, observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml", manufacturer: null } };
  return back
    ? { issues: [], found: ["barcode", "manufacturer", "batch_expiry"], packagingType: "box_carton", packagingConfidence: "high", surfaces: [{ surface: "back", confidence: "high", visibility: "full" }],
        barcode: "6151100000017", observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml", manufacturer: "Demo Dairy Ltd" } }
    : { issues: [], found: ["product_identity", "packaging"], packagingType: "box_carton", packagingConfidence: "high", surfaces: [{ surface: "front", confidence: "high", visibility: "full" }],
        barcode: null, observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml", manufacturer: null } };
}
function compareAnswer(data: { packagingVersions: { id: string; referenceIds: string[] }[] }, scanIds: string[]) {
  return { schemaVersion: "1", evidenceQuality: "good", groupsCompared: ["identity", "packaging", "text", "production"],
    versionComparisons: data.packagingVersions.map((v) => ({ packagingVersionId: v.id, referenceIds: v.referenceIds, match: "strong", mismatches: [] })),
    counterfeitMatches: [], textAgreement: "strong", alternativeExplanations: [], proposedAssessment: "strong_match", confidence: "high", recommendedNextCapture: null, _ids: scanIds.length };
}
const mock = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const send = (status: number, json: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(json)); };
    if (req.headers["x-goog-api-key"] !== KEY) return send(401, { error: { status: "UNAUTHENTICATED" } });
    if (req.method === "GET") {
      calls.models++;
      return mode.models === 200 ? send(200, { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent", "countTokens"] }) : send(mode.models, { error: { status: "NOT_FOUND" } });
    }
    calls.generate++;
    const b = JSON.parse(body) as { systemInstruction: { parts: { text: string }[] }; contents: { parts: { text?: string; inline_data?: { data: string } }[] }[]; generationConfig: Record<string, unknown> };
    if ("temperature" in b.generationConfig) problems.push("deprecated sampling parameter sent");
    const isFrame = b.systemInstruction.parts[0]?.text.includes("ONE photo");
    const isExtract = b.systemInstruction.parts[0]?.text.includes("catalogue registration form");
    if (isExtract) {
      calls.extract++;
      const nv = { value: null, status: "not_visible", view: "none" };
      const d = { text: null, day: null, month: null, year: null, status: "not_visible", view: "none" };
      const x = { productName: { value: "Yoghurt Drink", status: "read", view: "front" }, brand: { value: "Demo Dairy", status: "read", view: "front" }, variant: nv,
        netContent: { value: "500 ml", status: "read", view: "front" }, manufacturer: nv, countryOfManufacture: nv, category: { value: "packaged_food", status: "read" },
        barcodes: [], batchLot: nv, manufactured: d, expiry: { ...d, text: "EXP 08/2028", month: 8, year: 2028, status: "read", view: "front" },
        securityMarkings: [], regulatoryMarkings: [], otherIdentifiers: [] };
      return send(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(x) }] }, finishReason: "STOP" }] });
    }
    if (isFrame) calls.frame++; else {
      calls.compare++;
      const ps = b.contents[0]?.parts ?? [];
      compareSeen.push({
        scanIds: ps.filter((p) => p.text?.startsWith("SCAN IMAGE id=")).map((p) => (p.text ?? "").slice("SCAN IMAGE id=".length)),
        emptyImages: ps.filter((p) => p.inline_data && !p.inline_data.data).length,
        boundedSchema: /"(minItems|maxItems|minLength|maxLength|pattern)"/.test(JSON.stringify(b.generationConfig.responseJsonSchema ?? {})),
        bytes: body.length
      });
    }
    const g = mode.generate;
    if (typeof g === "number") return send(g, { error: { code: g, status: g === 404 ? "NOT_FOUND" : g === 429 ? "RESOURCE_EXHAUSTED" : "UNAVAILABLE", message: `models/x is not found for API version v1beta, or is not supported for generateContent. key=${KEY}` } }, mode.retryAfter ? { "retry-after": mode.retryAfter } : {});
    if (g === "compare-503" && !isFrame) return send(503, { error: { status: "UNAVAILABLE" } });
    if (g === "compare-400" && !isFrame) return send(400, { error: { code: 400, status: "INVALID_ARGUMENT", message: `Request contains an invalid argument. key=${KEY}` } });
    if (g === "malformed-once" && !malformedServed) { malformedServed = true; return send(200, { candidates: [{ content: { parts: [{ text: "definitely not json" }] } }] }); }
    const parts = b.contents[0]?.parts ?? [];
    let out: unknown;
    if (isFrame) out = await frameAnswer(parts.find((p) => p.inline_data)?.inline_data?.data ?? "");
    else out = compareAnswer(JSON.parse((parts.at(-1)?.text ?? "").split("\n").slice(1).join("\n")), parts.filter((p) => p.text?.startsWith("SCAN IMAGE")).map((p) => p.text ?? ""));
    if (!isFrame) delete (out as { _ids?: number })._ids;
    send(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50, totalTokenCount: 1050 } });
  });
});

// ---------------------------------------------------------------- app server per scenario
let app: ChildProcess | null = null;
let appLog = "";
let allLogs = "";
async function startApp(env: Record<string, string> = {}) {
  await stopApp();
  appLog = "";
  app = spawn(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "start", "-p", String(APP_PORT)], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: "production", APP_ENV: "test", DATABASE_URL: DB_URL, SESSION_SECRET: `ai-protect-${randomUUID()}${randomUUID()}`,
      AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", LOCAL_STORAGE_DIR: STORAGE, TRUST_PROXY_HEADERS: "1",
      AI_PROVIDER: "gemini", AI_MODEL_ID: "gemini-3.5-flash-lite", AI_PROVIDER_API_KEY: KEY, GEMINI_API_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1beta/models`,
      AI_BUDGET_PER_SCAN: "10", AI_BUDGET_PER_MINUTE: "1000", AI_BUDGET_PER_DAY: "100000", AI_MAX_RETRIES: "1", ...env
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  app.stdout?.on("data", (d) => { appLog += d; allLogs += d; });
  app.stderr?.on("data", (d) => { appLog += d; allLogs += d; });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${APP}/`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`app did not start:\n${appLog.slice(-2000)}`);
}
async function stopApp() {
  if (!app) return;
  const p = app;
  app = null;
  p.kill();
  await new Promise((r) => p.once("exit", r));
}
const sql = postgres(withDb("postgres"), { onnotice: () => undefined, max: 1 });
/** The same photo with a large magenta reflection over part of it (≈30% of the frame). */
async function withGlare(bytes: Buffer) {
  const m = await sharp(bytes).metadata();
  const w = m.width ?? 1000, h = m.height ?? 1000;
  return sharp(bytes).composite([{ input: { create: { width: Math.round(w * 0.6), height: Math.round(h * 0.6), channels: 3 as const, background: "#ff20ff" } }, left: 0, top: 0 }]).jpeg({ quality: 85 }).toBuffer();
}
/** Phase 40A: sent usage events recorded before the current scenario (events are append-only, so we count deltas). */
let usageBaseline = 0;
async function sentUsageEvents(): Promise<number> {
  const db = postgres(DB_URL, { onnotice: () => undefined, max: 1 });
  const [{ n } = { n: -1 }] = await db<{ n: number }[]>`select count(*) filter (where sent)::int as n from public.ai_usage_events`;
  await db.end();
  return n;
}
async function resetCounters() {
  compareSeen.length = 0;
  const db = postgres(DB_URL, { onnotice: () => undefined, max: 1 });
  await db`delete from public.rate_limits where bucket like 'ai:%'`;
  await db.end();
  usageBaseline = await sentUsageEvents();
  calls.models = calls.generate = calls.frame = calls.compare = calls.extract = 0;
  malformedServed = false;
}

// ---------------------------------------------------------------- a scanning client
class Client {
  cookie = "";
  ip = `10.9.${(Math.random() * 250) | 0}.${1 + ((Math.random() * 250) | 0)}`;
  async req(p: string, init: RequestInit = {}) {
    const res = await fetch(`${APP}${p}`, { ...init, headers: { origin: APP, "x-forwarded-for": this.ip, cookie: this.cookie, ...(init.headers as Record<string, string> ?? {}) } });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) { const kv = c.split(";")[0] ?? ""; const name = kv.split("=")[0]; this.cookie = [...this.cookie.split("; ").filter((x) => x && !x.startsWith(`${name}=`)), kv].join("; "); }
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }
  async scan() { const r = await this.req("/api/scans", { method: "POST" }); return r.body.scanId as string; }
  upload(scanId: string, bytes: Buffer, key?: string, source: "camera" | "gallery" = "camera", hint = "show_front") {
    const fd = new FormData();
    fd.set("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "p.jpg");
    fd.set("source", source);
    fd.set("hint", hint);
    return this.req(`/api/scans/${scanId}/images`, { method: "POST", body: fd, headers: key ? { "idempotency-key": key } : {} });
  }
}
const FRONT = readFileSync(path.join("tests", "e2e", "fixtures", "product.jpg"));
const BACK = readFileSync(path.join("tests", "e2e", "fixtures", "real", "genuine-back.jpg"));
/** Distinct photos of the front (so the duplicate check doesn't hide requests in these scenarios). */
async function frontVariant(i: number) {
  const marks = [0, 1, 2, 3].map((k) => {
    const x = 40 + ((i * 197 + k * 331) % 900), y = 60 + ((i * 263 + k * 151) % 1000);
    return { input: { create: { width: 220, height: 220, channels: 3 as const, background: k % 2 ? "#202060" : "#c03030" } }, left: x, top: y };
  });
  return sharp(FRONT).composite(marks).jpeg({ quality: 85 }).toBuffer();
}

// ---------------------------------------------------------------- scenarios
async function scenario(name: string, fn: () => Promise<void>, env: Record<string, string> = {}, m: Mode = { models: 200, generate: "ok" }, opts: { usageRecorded?: boolean } = {}) {
  console.log(`\n# ${name}`);
  mode = m;
  await resetCounters();
  await startApp(env);
  try { await fn(); } catch (e) { problems.push(`${name}: ${e instanceof Error ? e.message : e}`); console.log(`  FAIL - ${e}`); }
  // Phase 40A invariant, every scenario: each generation request that reached the provider is recorded exactly once as
  // a sent usage event — no more (no duplicates, no refusals counted as sent), no fewer.
  if (opts.usageRecorded !== false) {
    const recorded = (await sentUsageEvents()) - usageBaseline;
    check(recorded === calls.generate, `cost analytics: ${calls.generate} provider request(s) ↔ ${recorded} sent usage record(s)`);
  }
}

async function main() {
  // Disposable database with the fictional demo catalogue.
  await sql.unsafe(`drop database if exists ${DB}`);
  rmSync(STORAGE, { recursive: true, force: true });
  const built = spawnSync(process.execPath, ["scripts/dev-db.ts", DB, STORAGE, "--demo"], { env: { ...process.env, DATABASE_URL: DB_URL }, stdio: "inherit" });
  if (built.status !== 0) throw new Error("could not build the test database");
  await new Promise<void>((r) => mock.listen(MOCK_PORT, "127.0.0.1", () => r()));

  await scenario("1. The incident: model listed but generation returns 404 — ten photos in a row", async () => {
    const c = new Client();
    const id = await c.scan();
    const results = [];
    for (let i = 0; i < 10; i++) results.push(await c.upload(id, await frontVariant(i)));
    check(results[0]?.status === 503 && results[0]?.body.error === "ai_unavailable" && results[0]?.body.diag === "AI-404", "first photo: 503 ai_unavailable, Code AI-404 (not a photo-quality message)");
    check(results.every((r) => r.body.error === "ai_unavailable"), "all ten answered 'service unavailable', none as 'couldn't read that photo'");
    check(calls.generate === 1, `exactly ONE generation request reached the provider (got ${calls.generate})`);
    check(calls.models === 1, `one metadata check, cached (got ${calls.models})`);
    const st = await c.req("/api/ai/status");
    check(st.body.state === "unavailable" && st.body.diag === "AI-404", "status: unavailable (AI-404) for the next scan, before any photo");
    const db = postgres(DB_URL, { max: 1 });
    const [{ n } = { n: -1 }] = await db<{ n: number }[]>`select count(*)::int as n from public.scan_images where scan_id = ${id}`;
    await db.end();
    check(n === 0, "no failed photo was kept as evidence");
  }, {}, { models: 200, generate: 404 });

  await scenario("2. Model not in the catalogue (preflight 404): no generation request at all", async () => {
    const c = new Client();
    const id = await c.scan();
    for (let i = 0; i < 3; i++) await c.upload(id, await frontVariant(i));
    check(calls.generate === 0, `no generation requests (got ${calls.generate})`);
    const st = await c.req("/api/ai/status");
    check(st.body.state === "unavailable", "status: unavailable");
  }, {}, { models: 404, generate: "ok" });

  await scenario("3. 401 / 403: classified, never retried", async () => {
    for (const code of [401, 403]) {
      mode = { models: 200, generate: code };
      await resetCounters();
      await startApp();
      const c = new Client();
      const id = await c.scan();
      const r1 = await c.upload(id, await frontVariant(1));
      const r2 = await c.upload(id, await frontVariant(2));
      check(r1.body.error === "ai_unavailable" && r1.body.diag === `AI-${code}` && r2.body.error === "ai_unavailable", `${code}: ai_unavailable, Code AI-${code}`);
      check(calls.generate === 1, `${code}: one request in total (got ${calls.generate})`);
    }
  });

  await scenario("4. 429 with Retry-After: no immediate retry; submissions paused", async () => {
    const c = new Client();
    const id = await c.scan();
    const r = await c.upload(id, await frontVariant(1));
    check(r.status === 429 && r.body.error === "ai_rate_limited" && Number(r.body.retryAfterSeconds) >= 30, `429 → ai_rate_limited, retry after ${r.body.retryAfterSeconds}s`);
    for (let i = 2; i < 7; i++) await c.upload(id, await frontVariant(i));
    check(calls.generate === 1, `no retry and no further requests while paused (got ${calls.generate})`);
    check((await c.req("/api/ai/status")).body.state === "limited", "status: limited");
  }, {}, { models: 200, generate: 429, retryAfter: "40" });

  await scenario("5. 503 outage: bounded retries, then the circuit opens", async () => {
    const c = new Client();
    const id = await c.scan();
    for (let i = 0; i < 10; i++) await c.upload(id, await frontVariant(i));
    check(calls.generate <= 3, `ten photos → at most 3 requests (1 retry + circuit after 3 failures) — got ${calls.generate}`);
    const r = await c.upload(id, await frontVariant(11));
    check(r.body.error === "ai_temporarily_unavailable", "later photos: ai_temporarily_unavailable without sending");
  }, {}, { models: 200, generate: 503 });

  await scenario("6. Malformed answer: one counted retry, then success", async () => {
    const c = new Client();
    const id = await c.scan();
    const r = await c.upload(id, FRONT);
    check(r.status === 200, "photo accepted after one retry");
    check(calls.generate === 2, `retry counted: 2 requests (got ${calls.generate})`);
    const db = postgres(DB_URL, { max: 1 });
    const [{ hits } = { hits: 0 }] = await db<{ hits: number }[]>`select hits from public.rate_limits where bucket = ${`ai:scan:${id}`}`;
    const ev = await db<{ attempt_no: number; is_retry: boolean; outcome: string; cost_status: string; calls: number }[]>`
      select attempt_no, is_retry, outcome, cost_status, count(*) over (partition by call_id)::int as calls from public.ai_usage_events where scan_id = ${id} order by attempt_no`;
    await db.end();
    check(hits === 2, `both attempts counted in the scan budget (got ${hits})`);
    check(ev.map((e) => `${e.attempt_no}:${e.is_retry}:${e.outcome}:${e.cost_status}:${e.calls}`).join(",") === "1:false:malformed:unpriced:2,2:true:success:estimated:2",
      `cost analytics: the malformed answer (no usage reported) and its retry are two attempts of one call (got ${ev.map((e) => `${e.attempt_no}:${e.is_retry}:${e.outcome}:${e.cost_status}`).join(",")})`);
  }, {}, { models: 200, generate: "malformed-once" });

  await scenario("7. Duplicates and idempotency: the same photo / the same request never costs twice", async () => {
    const c = new Client();
    const id = await c.scan();
    const a = await c.upload(id, FRONT);
    const b = await c.upload(id, FRONT);
    check(a.status === 200 && b.status === 200 && (b.body.lastImage as { duplicate?: boolean })?.duplicate === true
      && (b.body.lastImage as { id: string }).id !== (a.body.lastImage as { id: string }).id && b.body.imageCount === 2,
      "the same photo again → kept as its own photo, analysis reused (duplicate), no request");
    const key = randomUUID();
    const v = await frontVariant(3);
    const [x, y] = await Promise.all([c.upload(id, v, key), c.upload(id, v, key)]);
    const z = await c.upload(id, v, key);
    check([x.status, y.status].sort().join(",") === "200,409" && z.status === 200, `same idempotency key: one analysis, the concurrent repeat is 'in progress', a later repeat gets the first answer (${x.status},${y.status},${z.status})`);
    check(calls.frame === 2, `only 2 frame analyses for 5 submissions (got ${calls.frame})`);
  });

  await scenario("8. Budgets: per scan (keeping one for verification) and global per minute under concurrency", async () => {
    const c = new Client();
    const id = await c.scan();
    const out = [];
    for (let i = 0; i < 6; i++) out.push(await c.upload(id, await frontVariant(i)));
    const refused = out.filter((r) => r.body.error === "ai_budget_exhausted");
    check(calls.frame === 3, `per-scan budget 4 → 3 frame analyses (1 kept for verification) — got ${calls.frame}`);
    check(refused.length === 3 && refused.every((r) => r.status === 429), "the rest refused with ai_budget_exhausted, nothing sent");
    // Global per-minute budget (5) with 12 concurrent photos from 12 scans.
    await resetCounters();
    const clients = Array.from({ length: 12 }, () => new Client());
    const ids = await Promise.all(clients.map((k) => k.scan()));
    const all = await Promise.all(clients.map(async (k, i) => k.upload(ids[i] as string, await frontVariant(100 + i))));
    check(calls.generate === 5, `12 concurrent submissions, per-minute budget 5 → exactly 5 requests (got ${calls.generate})`);
    check(all.filter((r) => r.body.error === "ai_budget_exhausted").length === 7, "7 refused before sending");
  }, { AI_BUDGET_PER_SCAN: "4", AI_BUDGET_PER_MINUTE: "5" });

  await scenario("9. Verification during an outage: no verdict, evidence kept, then a later explicit retry works", async () => {
    const c = new Client();
    const id = await c.scan();
    check((await c.upload(id, FRONT)).status === 200, "front accepted");
    const back = await c.upload(id, BACK);
    check(back.status === 200 && (back.body as { sufficient?: boolean }).sufficient === true, "back accepted; evidence and surfaces sufficient");
    mode = { models: 200, generate: "compare-503" };
    const v = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    check(v.status === 503 && v.body.error === "ai_temporarily_unavailable", `verification → ai_temporarily_unavailable (got ${v.status} ${v.body.error})`);
    const db = postgres(DB_URL, { max: 1 });
    const [s] = await db<{ status: string; results: number; images: number }[]>`select status, (select count(*)::int from public.verification_results where scan_id = ${id}) as results,
      (select count(*)::int from public.scan_images where scan_id = ${id} and usable) as images from public.scans where id = ${id}`;
    check(s?.status === "capturing" && s?.results === 0, "no verification result stored; scan back to capturing");
    check(s?.images === 2, "both photos (front + back evidence) kept");
    check(calls.compare === 2, `comparison: one request + one retry (got ${calls.compare})`);
    mode = { models: 200, generate: "ok" };
    await new Promise((r) => setTimeout(r, 200));
    const again = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    const [s2] = await db<{ results: number }[]>`select (select count(*)::int from public.verification_results where scan_id = ${id}) as results`;
    await db.end();
    check(again.status === 200 && s2?.results === 1, `explicit retry after recovery verifies (status ${again.status})`);
  });

  await scenario("10. Verification can't bypass the generation budget", async () => {
    const c = new Client();
    const id = await c.scan();
    await c.upload(id, FRONT);
    await c.upload(id, BACK);
    const db = postgres(DB_URL, { max: 1 });
    await db`update public.rate_limits set hits = 100000 where bucket = 'ai:gen'`; // daily budget used up elsewhere
    const v = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    const [s] = await db<{ results: number; status: string }[]>`select status, (select count(*)::int from public.verification_results where scan_id = ${id}) as results from public.scans where id = ${id}`;
    await db.end();
    check(v.status === 429 && v.body.error === "ai_budget_exhausted", `verification refused: ai_budget_exhausted (got ${v.status} ${v.body.error})`);
    check(calls.compare === 0 && s?.results === 0 && s?.status === "capturing", "no comparison request, no verdict, scan kept");
  }, { AI_BUDGET_PER_DAY: "5" });

  await scenario("12. Upload verification answered with HTTP 400 (the AI-400 report): classified, never retried, nothing stored, photos kept; after the fix an explicit retry verifies", async () => {
    const c = new Client();
    const id = await c.scan();
    check((await c.upload(id, FRONT, undefined, "gallery", "show_front")).status === 200, "front uploaded (gallery)");
    const back = await c.upload(id, BACK, undefined, "gallery", "show_back_label");
    check(back.status === 200 && (back.body as { sufficient?: boolean }).sufficient === true, "back uploaded; evidence sufficient");
    mode = { models: 200, generate: "compare-400" };
    const v = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    check(v.status >= 400 && (v.body as { diag?: string }).diag === "AI-400", `verification → error with code AI-400 (got ${v.status} ${String(v.body.error)} ${String((v.body as { diag?: string }).diag)})`);
    check(calls.compare === 1, `HTTP 400 is never retried: exactly one comparison request (got ${calls.compare})`);
    const sent = compareSeen[0];
    check(!!sent && sent.scanIds.length === 2 && sent.emptyImages === 0, `the request carried both photos and no empty image (${sent?.scanIds.length} photos, ${sent?.emptyImages} empty)`);
    check(!!sent && !sent.boundedSchema, "the comparison schema was sent without size/format bounds (Phase 36)");
    check(!!sent && sent.bytes < 20_000_000, `request size within the provider's 20 MB inline limit (${Math.round((sent?.bytes ?? 0) / 1024)} KB)`);
    const reasonLine = appLog.split("\n").find((l) => l.includes("[ai:gemini] compare")) ?? "";
    check(/AI-400 .*reason="Request contains an invalid argument\. key=\[(key|redacted)\]"/.test(reasonLine) && !appLog.includes(KEY), `the provider's reason is in the server log, key redacted (${reasonLine.replace(/^.*reason=/, "reason=").slice(0, 120)})`);
    const db = postgres(DB_URL, { max: 1 });
    const [s] = await db<{ status: string; results: number; images: number }[]>`select status, (select count(*)::int from public.verification_results where scan_id = ${id}) as results,
      (select count(*)::int from public.scan_images where scan_id = ${id}) as images from public.scans where id = ${id}`;
    check(s?.status === "capturing" && s?.results === 0 && s?.images === 2, `no result stored, scan back to capturing, both photos kept (${s?.status}, ${s?.results}, ${s?.images})`);
    // The circuit breaker is unchanged: a configuration-class failure stops further requests on this server …
    const blocked = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    check(blocked.status >= 400 && calls.compare === 1, `while unresolved, a second Verify now sends nothing (got ${blocked.status}, ${calls.compare} requests)`);
    // … until the cause is fixed and deployed (a new server process): the same scan then verifies, no re-upload.
    mode = { models: 200, generate: "ok" };
    await startApp();
    const again = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    const [s2] = await db<{ results: number; sessions: number }[]>`select (select count(*)::int from public.verification_results where scan_id = ${id}) as results`;
    await db.end();
    check(again.status === 200 && s2?.results === 1, `explicit retry after the fix verifies the same scan (status ${again.status})`);
  });

  await scenario("13. Authenticity exclusion (Phase 35/36): a partially readable upload identifies, but is never sent to the comparison", async () => {
    const c = new Client();
    const id = await c.scan();
    const front = await c.upload(id, await withGlare(FRONT), undefined, "gallery", "show_front");
    const frontId = (front.body as { lastImage?: { id: string } }).lastImage?.id ?? "";
    const frontView = (front.body as { images?: { id: string; state?: string; usable: boolean }[] }).images?.find((i) => i.id === frontId);
    check(frontView?.state === "partial" && frontView.usable === true, `glare front kept as partially readable (${frontView?.state})`);
    const back = await c.upload(id, BACK, undefined, "gallery", "show_back_label");
    const backId = (back.body as { lastImage?: { id: string } }).lastImage?.id ?? "";
    check((back.body as { sufficient?: boolean }).sufficient === true, "evidence sufficient (identity from the partial front, details from the back)");
    const v = await c.req(`/api/scans/${id}/analyze`, { method: "POST" });
    check(v.status === 200, `verification completes (got ${v.status})`);
    const sent = compareSeen.at(-1);
    check(!!sent && sent.scanIds.includes(backId) && !sent.scanIds.includes(frontId), `comparison got the clear back only, never the partial front (sent ${sent?.scanIds.length})`);
    const db = postgres(DB_URL, { max: 1 });
    const [ev] = await db<{ n: number }[]>`select count(*)::int as n from public.scan_evidence where image_id = ${frontId} and item = 'product_identity'`;
    const [s] = await db<{ variant: string | null; results: number }[]>`select variant_id as variant, (select count(*)::int from public.verification_results where scan_id = ${id}) as results from public.scans where id = ${id}`;
    check((ev?.n ?? 0) === 1 && !!s?.variant && s.results === 1, "the partial front's product identity counted; the product was identified; one result stored");

    // Only partially readable photos: no comparison request at all, and never a positive verdict.
    const c2 = new Client();
    const id2 = await c2.scan();
    await c2.upload(id2, await withGlare(FRONT), undefined, "gallery", "show_front");
    const b2 = await c2.upload(id2, await withGlare(BACK), undefined, "gallery", "show_back_label");
    const before = calls.compare;
    const v2 = await c2.req(`/api/scans/${id2}/analyze`, { method: "POST" });
    const [r2] = await db<{ verdict: string | null }[]>`select verdict::text as verdict from public.verification_results where scan_id = ${id2}`;
    await db.end();
    check(calls.compare === before, `no comparison request when no clear photo remains (${calls.compare - before} sent)`);
    check(v2.status !== 200 || (r2?.verdict !== "strong_match" && r2?.verdict !== "verified_by_manufacturer"), `never a positive verdict from partial photos (${v2.status}, ${r2?.verdict ?? "no result"}, eligible=${String((b2.body as { sufficient?: boolean }).sufficient)})`);
  });

  await scenario("14. The live camera path is unchanged: a camera photo with the same reflection is still rejected", async () => {
    const c = new Client();
    const id = await c.scan();
    const r = await c.upload(id, await withGlare(FRONT), undefined, "camera", "show_front");
    const img = (r.body as { lastImage?: { usable: boolean; issues: string[] } }).lastImage;
    check(r.status === 200 && img?.usable === false && img.issues.includes("glare"), `camera photo with glare → unusable, as before (${img?.usable}, ${img?.issues.join(",")})`);
  });

  await scenario("11. Admin registration reads: admin only, one request per photo set (reused), own daily budget", async () => {
    const anon = new Client();
    check((await anon.req("/api/admin/extract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: [] }) })).status === 401, "not signed in → 401");
    const staff = async (email: string) => {
      const c = new Client();
      await c.req("/api/admin/login/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
      const otp = await c.req(`/api/dev/otp?channel=email&value=${encodeURIComponent(email)}`);
      const v = await c.req("/api/admin/login/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code: otp.body.code }) });
      if (v.status !== 200) throw new Error(`staff sign-in failed for ${email}: ${v.status}`);
      return c;
    };
    const upload = async (c: Client, bytes: Buffer) => {
      const start = await c.req("/api/admin/uploads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ use: "reference", view: "front", type: "image/jpeg", size: bytes.length }) });
      const up = start.body.upload as { url: string; headers: Record<string, string> };
      await c.req(up.url, { method: "PUT", body: new Uint8Array(bytes), headers: up.headers });
      const done = await c.req("/api/admin/uploads/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: start.body.token }) });
      return done.body.token as string;
    };
    const extract = (c: Client, tokens: string[]) => c.req("/api/admin/extract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens }) });
    const reviewer = await staff("dev-reviewer@pova.test");
    const rt = await upload(reviewer, await frontVariant(1));
    check((await extract(reviewer, [rt])).status === 403, "reviewer (not admin) → 403, nothing sent");
    const admin = await staff("dev-admin@pova.test");
    const t1 = await upload(admin, await frontVariant(1));
    const a = await extract(admin, [t1]);
    const s = a.body.suggestions as { brand?: { value: string }; expiry?: { date: { iso: string; precision: string } } } | undefined;
    check(a.status === 200 && s?.brand?.value === "Demo Dairy" && s.expiry?.date?.precision === "month" && s.expiry.date.iso === "2028-08-01", "admin → suggestions (EXP 08/2028 kept at month precision)");
    const again = await extract(admin, [t1]);
    check(again.status === 200 && again.body.reused === true && calls.extract === 1, `same photos again → reused, still 1 request (got ${calls.extract})`);
    const t2 = await upload(admin, await frontVariant(2));
    check((await extract(admin, [t2])).status === 200 && calls.extract === 2, "new photos → a second request");
    const t3 = await upload(admin, await frontVariant(3));
    const over = await extract(admin, [t3]);
    check(over.status === 429 && over.body.error === "ai_budget_exhausted" && calls.extract === 2, `admin daily budget (2) → refused before sending (got ${over.status}, ${calls.extract} requests)`);
    check(calls.frame === 0 && calls.compare === 0, "admin reads never count as scan analyses");
    const db = postgres(DB_URL, { max: 1 });
    const [{ n } = { n: -1 }] = await db<{ n: number }[]>`select coalesce(sum(hits), 0)::int as n from public.rate_limits where bucket = 'ai:admin'`;
    await db.end();
    check(n === 2, `admin usage is observable separately (ai:admin = ${n})`);
    // Phase 33: with the admin daily limit reached, a reference awaiting approval says so up front and offers the
    // explicit manual comparison (no check button that would only be refused). Nothing is sent.
    const db2 = postgres(DB_URL, { max: 1 });
    const [pv] = await db2<{ pv: string; variant: string; source: string }[]>`
      select r.packaging_version_id as pv, v.variant_id as variant, r.source_id as source from public.genuine_references r
      join public.packaging_versions v on v.id = r.packaging_version_id where v.state = 'current' order by r.created_at limit 1`;
    let pageOk = false;
    if (pv) {
      await db2`insert into public.genuine_references (packaging_version_id, source_id, status) values (${pv.pv}, ${pv.source}, 'pending')`;
      const before = calls.extract;
      const html = await (await fetch(`${APP}/admin/variants/${pv.variant}`, { headers: { cookie: admin.cookie, "x-forwarded-for": admin.ip } })).text();
      // (This reference has no photos yet, so verifying itself stays blocked by the completeness guard — the
      // manual confirmation is covered by the unit and end-to-end tests.)
      // Phase 34: the optional AI check stays visible but disabled, with a short reason; nothing is sent.
      const btn = /<button[^>]*data-testid="consistency-run"[^>]*>/.exec(html)?.[0] ?? "";
      pageOk = html.includes("AI check unavailable. You can review the details manually.") && /\sdisabled(=""|\s|>)/.test(btn)
        && html.includes("AI limit reached or unavailable.") && calls.extract === before;
      if (!pageOk) console.log(`    (page: ${html.length} bytes, message=${html.includes("AI check unavailable")}, run=${html.includes("consistency-run")}, consistency=${html.includes('data-testid="consistency"')})`);
    }
    await db2.end();
    check(pageOk, "admin AI limit reached → 'AI check unavailable. You can review the details manually.', the AI check shown but disabled, no request sent");
  }, { AI_BUDGET_ADMIN_PER_DAY: "2" });

  await scenario("15. Cost analytics (Phase 40A): usage and estimated cost recorded from the provider's own counts; an analytics failure never blocks verification", async () => {
    const c = new Client();
    const id = await c.scan();
    const r = await c.upload(id, await frontVariant(41));
    check(r.status === 200, `photo accepted (${r.status})`);
    const db = postgres(DB_URL, { onnotice: () => undefined, max: 1 });
    const rows = await db<{ category: string; sent: boolean; outcome: string; prompt_tokens: number | null; output_tokens: number | null; thinking_tokens: number | null;
      cached_tokens: number | null; total_tokens: number | null; cost_status: string; cost_basis: string | null; estimated_usd: string | null; usd_ngn_rate: string | null; estimated_ngn: string | null;
      model: string; provider: string; is_retry: boolean }[]>`select * from public.ai_usage_events where scan_id = ${id}`;
    const e = rows[0];
    check(rows.length === 1 && e?.category === "consumer_frame" && e.sent && e.outcome === "success" && e.provider === "gemini" && e.model === "gemini-3.5-flash-lite" && !e.is_retry,
      "one consumer image-analysis record linked to the scan session");
    check(e?.prompt_tokens === 1000 && e.output_tokens === 50 && e.total_tokens === 1050 && e.thinking_tokens === null && e.cached_tokens === null,
      "reported token counts stored as reported; omitted thinking/cached counts stay unknown (null), not 0");
    check(e?.cost_status === "estimated" && e.cost_basis === "reconciled_from_total" && Math.abs(Number(e.estimated_usd) - 0.000425) < 1e-12
      && Number(e.usd_ngn_rate) === 1380 && Math.abs(Number(e.estimated_ngn) - 0.5865) < 1e-9,
      `estimated cost = 1,000 × $0.30/M + 50 × $2.50/M = $0.000425 = ₦0.5865 at ₦1,380 (got ${e?.estimated_usd} / ${e?.estimated_ngn})`);
    // The analytics table becomes unwritable: verification must carry on exactly as before.
    await db`revoke insert on public.ai_usage_events from service_role`;
    try {
      const t0 = Date.now();
      const r2 = await c.upload(id, await frontVariant(42));
      const slowest = Date.now() - t0;
      check(r2.status === 200, `with analytics writes failing, the photo is still analysed and accepted (${r2.status})`);
      check(calls.generate === 2, `still exactly one provider request per photo — recording never repeats an AI call (got ${calls.generate})`);
      check(/\[ai:usage\] could not record 1 usage event\(s\) \(analytics table unavailable\); verification unaffected/.test(appLog), "the lost record is logged (counts only, no ids or personal data)");
      check(slowest < 5000, `the failed write did not hold the photo up (${slowest} ms end to end)`);
    } finally {
      await db`grant insert on public.ai_usage_events to service_role`;
    }
    const [{ n } = { n: -1 }] = await db<{ n: number }[]>`select count(*)::int as n from public.ai_usage_events where scan_id = ${id}`;
    check(n === 1, "nothing half-written while the table was unavailable");
    // Durable detection across instances and restarts: the usage guard's committed per-scan counter shows the gap.
    const [{ hits } = { hits: -1 }] = await db<{ hits: number }[]>`select hits from public.rate_limits where bucket = ${`ai:scan:${id}`}`;
    check(hits === 2 && n === 1, `reconciliation finds the missing record: counter ${hits} vs ${n} usage record(s)`);
    const [{ raw } = { raw: -1 }] = await db<{ raw: number }[]>`select count(*)::int as raw from information_schema.columns where table_name = 'ai_usage_events' and column_name ~ 'prompt_text|response|image|email|phone|key'`;
    check(raw === 0, "no prompt, response, image, key or contact columns exist on usage records");
    await db.end();
  }, {}, { models: 200, generate: "ok" }, { usageRecorded: false });

  await stopApp();
  // Secrets: the key never appears in server output (incl. the mock's error message, which echoed it) or responses.
  check(!allLogs.includes(KEY), "the API key never appears in the server logs of any scenario");
  check(/\[ai:gemini\] frame model=gemini-3\.5-flash-lite AI-404 code=model_unavailable/.test(allLogs), "failed attempts are logged with model, safe code and classification");
}

main()
  .catch((e) => problems.push(String(e)))
  .finally(async () => {
    await stopApp();
    mock.close();
    await sql.unsafe(`drop database if exists ${DB}`).catch(() => undefined);
    await sql.end();
    rmSync(STORAGE, { recursive: true, force: true });
    if (problems.length) { console.error(`\nAI PROTECTION TEST FAILED:\n- ${problems.join("\n- ")}`); process.exit(1); }
    console.log("\nAI PROTECTION TEST PASSED (mocked provider network; no live Gemini requests)");
  });
