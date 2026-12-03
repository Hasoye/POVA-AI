// Phase 40A: local latency comparison of AI usage recording on the photo-analysis path — real production build, local
// PostgreSQL, MOCKED Gemini network (no live requests). Measures end-to-end photo upload time (each photo is one AI
// frame analysis) under:
//   A. baseline  — a build without cost analytics (set BASELINE_DIR to a built Phase 39 tree; skipped if unset)
//   B. normal    — analytics recording working
//   C. failing   — INSERT on ai_usage_events revoked (permanent failure)
//   D. slow      — ai_usage_events locked by another session (the write hits lock_timeout and is cancelled server-side)
//
//   npm run build && BASELINE_DIR=/path/to/phase39 node scripts/bench-ai-recording.ts
//
// Needs PostgreSQL at TEST_DATABASE_URL (default postgres://postgres:postgres@127.0.0.1:5432); uses its own database.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import postgres from "postgres";
import sharp from "sharp";

const BASE_DB = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432";
const DB = "pova_bench_recording";
const withDb = (db: string) => { const u = new URL(BASE_DB); u.pathname = `/${db}`; return u.toString(); };
const DB_URL = withDb(DB);
const STORAGE = path.join(".data", "bench-recording");
const N = Number(process.env.BENCH_N ?? 25);
const KEY = `mock-key-${randomUUID()}`;
const MOCK_PORT = 3397, APP_PORT = 3304, APP = `http://127.0.0.1:${APP_PORT}`;

const frame = { issues: [], found: ["product_identity", "packaging"], packagingType: "box_carton", packagingConfidence: "high",
  surfaces: [{ surface: "front", confidence: "high", visibility: "full" }], barcode: null,
  observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml", manufacturer: null } };
let generate = 0;
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "GET") return res.end(JSON.stringify({ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] }));
    generate++;
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(frame) }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 2800, candidatesTokenCount: 150, totalTokenCount: 2950 } }));
  });
});

let app: ChildProcess | null = null;
async function startApp(dir: string) {
  await stopApp();
  app = spawn(process.execPath, [path.join(dir, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(APP_PORT)], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: "production", APP_ENV: "test", DATABASE_URL: DB_URL, SESSION_SECRET: `bench-${randomUUID()}${randomUUID()}`,
      AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", LOCAL_STORAGE_DIR: path.resolve(STORAGE), TRUST_PROXY_HEADERS: "1",
      AI_PROVIDER: "gemini", AI_MODEL_ID: "gemini-3.5-flash-lite", AI_PROVIDER_API_KEY: KEY, GEMINI_API_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1beta/models`,
      AI_BUDGET_PER_SCAN: "10", AI_BUDGET_PER_MINUTE: "100000", AI_BUDGET_PER_DAY: "1000000" },
    stdio: "ignore"
  });
  for (let i = 0; i < 120; i++) { try { if ((await fetch(`${APP}/`)).ok) return; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  throw new Error("app did not start");
}
async function stopApp() { if (!app) return; const p = app; app = null; p.kill(); await new Promise((r) => p.once("exit", r)); }

const FRONT = readFileSync(path.join("tests", "e2e", "fixtures", "product.jpg"));
async function variant(i: number) {
  const marks = [0, 1, 2].map((k) => ({ input: { create: { width: 200, height: 200, channels: 3 as const, background: k % 2 ? "#202060" : "#c03030" } },
    left: 40 + ((i * 197 + k * 331) % 900), top: 60 + ((i * 263 + k * 151) % 1000) }));
  return sharp(FRONT).composite(marks).jpeg({ quality: 85 }).toBuffer();
}
async function upload(bytes: Buffer): Promise<{ ms: number; status: number }> {
  const ip = `10.7.${(Math.random() * 250) | 0}.${1 + ((Math.random() * 250) | 0)}`;
  const h = { origin: APP, "x-forwarded-for": ip };
  const s = await fetch(`${APP}/api/scans`, { method: "POST", headers: h });
  const cookie = (s.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const { scanId } = (await s.json()) as { scanId: string };
  const fd = new FormData();
  fd.set("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "p.jpg");
  fd.set("source", "camera");
  fd.set("hint", "show_front");
  const t0 = performance.now();
  const r = await fetch(`${APP}/api/scans/${scanId}/images`, { method: "POST", body: fd, headers: { ...h, cookie } });
  await r.arrayBuffer();
  return { ms: performance.now() - t0, status: r.status };
}
const stats = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] ?? NaN;
  return { median: q(0.5), p95: q(0.95), max: s[s.length - 1] ?? NaN }; };

async function run(label: string, dir: string, during?: (db: postgres.Sql) => Promise<() => Promise<void>>) {
  await startApp(dir);
  const photos = await Promise.all(Array.from({ length: N + 3 }, (_, i) => variant(i + label.length * 100)));
  for (let i = 0; i < 3; i++) await upload(photos[i] as Buffer); // warm-up (JIT, connections, preflight cache)
  const db = postgres(DB_URL, { max: 2, onnotice: () => undefined });
  const undo = during ? await during(db) : async () => undefined;
  const before = generate;
  const times: number[] = [];
  let failures = 0;
  try {
    for (let i = 3; i < N + 3; i++) { const r = await upload(photos[i] as Buffer); times.push(r.ms); if (r.status !== 200) failures++; }
  } finally { await undo(); }
  const [{ n } = { n: 0 }] = await db<{ n: number }[]>`select count(*)::int as n from information_schema.tables where table_name = 'ai_usage_events'`;
  await db.end();
  const s = stats(times);
  console.log(`${label.padEnd(10)} median ${s.median.toFixed(1)} ms · p95 ${s.p95.toFixed(1)} ms · max ${s.max.toFixed(1)} ms · non-200: ${failures} · provider requests: ${generate - before} for ${N} photos${n ? "" : " (no analytics table)"}`);
  await stopApp();
}

async function main() {
  const admin = postgres(withDb("postgres"), { max: 1, onnotice: () => undefined });
  await admin.unsafe(`drop database if exists ${DB}`);
  rmSync(STORAGE, { recursive: true, force: true });
  const built = spawnSync(process.execPath, ["scripts/dev-db.ts", DB, STORAGE, "--demo"], { env: { ...process.env, DATABASE_URL: DB_URL }, stdio: "ignore" });
  if (built.status !== 0) throw new Error("could not build the bench database");
  await new Promise<void>((r) => mock.listen(MOCK_PORT, "127.0.0.1", () => r()));
  console.log(`${N} photo uploads per condition (one mocked Gemini frame analysis each; zero provider latency, so differences are P.O.V.A's own)`);
  if (process.env.BASELINE_DIR) await run("A baseline", process.env.BASELINE_DIR);
  else console.log("A baseline skipped (set BASELINE_DIR to a built tree without cost analytics)");
  await run("B normal", process.cwd());
  await run("C failing", process.cwd(), async (db) => {
    await db`revoke insert on public.ai_usage_events from service_role`;
    return async () => { await db`grant insert on public.ai_usage_events to service_role`; };
  });
  await run("D slow", process.cwd(), async () => {
    // Another session holds an exclusive lock for the whole run (a stuck migration, a long vacuum…).
    const locker = postgres(DB_URL, { max: 1, onnotice: () => undefined });
    let release: () => void = () => undefined;
    const held = locker.begin(async (tx) => { await tx`lock table public.ai_usage_events in access exclusive mode`; await new Promise<void>((r) => { release = r; }); });
    await new Promise((r) => setTimeout(r, 300));
    return async () => { release(); await held; await locker.end(); };
  });
  await admin.unsafe(`drop database if exists ${DB}`);
  await admin.end();
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await stopApp(); mock.close(); rmSync(STORAGE, { recursive: true, force: true }); });
