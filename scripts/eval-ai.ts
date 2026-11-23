// npm run eval:ai — real-AI evaluation on the temporary MVP backend (Windows, macOS, Linux).
// 1. loads .env.local (values never printed)  2. checks AI_PROVIDER_API_KEY / AI_MODEL_ID  3. builds a fresh LOCAL
// evaluation database with FICTIONAL assets only  4. builds and starts the app with the real provider
// 5. runs the 14 scenarios through the HTTP API  6. writes test-results/ai-eval/<provider>/report.md
// Options: EVAL_DRY=1 (dev stand-in) · EVAL_ONLY=01-genuine,06-barcode-mismatch · EVAL_SKIP_BUILD=1 · EVAL_PACE_MS=4000
//          EVAL_PREFLIGHT_ONLY=1 (stop after the configuration checks) · EVAL_ENV_FILE=.env.local
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { SCENARIOS } from "../tests/ai-eval/scenarios.ts";
import { loadEnvFile } from "./lib/envfile.ts";
import { applySqlFiles, recreateDatabase } from "./lib/pg.ts";

const envFile = process.env.EVAL_ENV_FILE ?? ".env.local";
const env = loadEnvFile(envFile);
const dry = env.EVAL_DRY === "1";
const say = (m: string) => console.log(`[eval:ai] ${m}`);

// ---- 1-2. configuration (presence only, never values)
function pickProvider(): "gemini" | "anthropic" | "dev" {
  if (dry) return "dev";
  if (env.AI_PROVIDER === "gemini" || env.AI_PROVIDER === "anthropic") return env.AI_PROVIDER;
  const model = (env.AI_MODEL_ID ?? "").toLowerCase();
  if (model.startsWith("gemini")) return "gemini";
  if (model.startsWith("claude")) return "anthropic";
  return "gemini";
}
const provider = pickProvider();
if (!dry) {
  const missing = ["AI_PROVIDER_API_KEY", "AI_MODEL_ID"].filter((k) => !env[k]);
  for (const k of ["AI_PROVIDER_API_KEY", "AI_MODEL_ID"]) say(`${k}: ${env[k] ? "set" : "MISSING"}`);
  if (missing.length) {
    say(`Add ${missing.join(" and ")} to ${envFile} (or the environment) and run again. Nothing was changed.`);
    process.exit(2);
  }
  say(`provider: ${provider} · model: ${env.AI_MODEL_ID}`);
} else say("dry run with the development stand-in (no AI calls)");
if (env.EVAL_PREFLIGHT_ONLY === "1") { say("preflight only: configuration OK"); process.exit(0); }

// ---- fixtures (committed; regenerated only if missing)
const FIX = "tests/ai-eval/fixtures";
const needed = new Set(SCENARIOS.flatMap((s) => s.images).concat(["ref-orig-2026-front", "ref-orig-2025-front", "ref-choc-2027-front", "ref-greek-front"]));
const missingFx = [...needed].filter((f) => !existsSync(`${FIX}/${f}.jpg`));
if (missingFx.length) {
  say(`regenerating ${missingFx.length} missing fixtures`);
  const r = spawnSync(process.platform === "win32" ? "python" : "python3", ["scripts/make-eval-fixtures.py"], { stdio: "inherit" });
  if (r.status !== 0) { say("Fixtures missing and Python/Pillow unavailable. Restore tests/ai-eval/fixtures from the project ZIP."); process.exit(3); }
}

// ---- 3. fresh local evaluation database with fictional assets
const base = env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/pova_dev";
const evalDb = await recreateDatabase(base, "pova_ai_eval");
const migrations = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => `supabase/migrations/${f}`);
await applySqlFiles(evalDb, ["supabase/tests/00_supabase_shim.sql", ...migrations, "supabase/seed/dev_accounts.sql", "supabase/seed/dev_seed.sql", "supabase/seed/dev_rules.sql", "supabase/seed/eval_seed.sql"]);
const storage = path.resolve(".data/ai-eval");
rmSync(storage, { recursive: true, force: true });
const REFS: Record<string, string[]> = {
  "d6000000-0000-4000-8000-000000000001": ["ref-orig-2026-front", "ref-orig-2026-back", "ref-orig-2026sticker-front"],
  "d6000000-0000-4000-8000-000000000002": ["ref-orig-2025-front", "ref-orig-2025-back"],
  "d6000000-0000-4000-8000-000000000004": ["ref-choc-2026-front", "ref-choc-2026-back"],
  "d6000000-0000-4000-8000-000000000005": ["ref-choc-2027-front", "ref-choc-2027-back"],
  "d6000000-0000-4000-8000-000000000006": ["ref-greek-front"]
};
{
  const sql = postgres(evalDb, { onnotice: () => undefined, max: 1 });
  for (const [ref, files] of Object.entries(REFS)) {
    for (const [i, f] of files.entries()) {
      const p = `${ref}/${randomUUID()}.jpg`;
      const full = path.join(storage, "reference-assets", p);
      mkdirSync(path.dirname(full), { recursive: true });
      copyFileSync(`${FIX}/${f}.jpg`, full);
      await sql`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${ref}, ${p}, ${i === 0 ? "front" : "detail"}, 'image/jpeg', ${statSync(full).size})`;
    }
  }
  await sql.end();
}
say("evaluation database ready (fictional Demo Dairy catalogue)");

// ---- 4. build + start the app with the selected provider
const nextBin = path.join("node_modules", "next", "dist", "bin", "next");
if (env.EVAL_SKIP_BUILD !== "1") {
  say("building the app (EVAL_SKIP_BUILD=1 to skip)…");
  const b = spawnSync(process.execPath, [nextBin, "build"], { stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  if (b.status !== 0) { say("build failed — run `npm run build` to see the error"); process.exit(4); }
}
const PORT = Number(env.EVAL_PORT ?? 3300);
const outDir = `test-results/ai-eval/${dry ? "dry" : provider}`;
mkdirSync(outDir, { recursive: true });
// Per-run secret for the internal evaluation route; held only by this process and the server it starts.
const evalToken = randomBytes(32).toString("hex");
const serverEnv: Record<string, string> = {
  ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string")),
  APP_ENV: "test", DATABASE_URL: evalDb, AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", LOCAL_STORAGE_DIR: storage,
  TRUST_PROXY_HEADERS: "1", SESSION_SECRET: `eval-${randomBytes(24).toString("hex")}`, AI_PROVIDER: provider, NEXT_TELEMETRY_DISABLED: "1",
  EVAL_INTERNAL_TOKEN: evalToken,
  ...(dry ? {} : { AI_PROVIDER_API_KEY: env.AI_PROVIDER_API_KEY as string, AI_MODEL_ID: env.AI_MODEL_ID as string })
};
if (process.env.HTTPS_PROXY && !env.GEMINI_API_BASE_URL) serverEnv.NODE_USE_ENV_PROXY = "1";
if (env.GEMINI_API_BASE_URL) serverEnv.GEMINI_API_BASE_URL = env.GEMINI_API_BASE_URL;
const server = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], { env: serverEnv, stdio: ["ignore", "ignore", "ignore"] });
const stop = () => { if (!server.killed) server.kill(); };
process.on("exit", stop);
process.on("SIGINT", () => { stop(); process.exit(130); });
const baseUrl = `http://localhost:${PORT}`;
let up = false;
for (let i = 0; i < 80 && !up; i++) {
  try { up = (await fetch(baseUrl)).ok; } catch { await new Promise((r) => setTimeout(r, 500)); }
}
if (!up) { say(`app did not start on port ${PORT} (set EVAL_PORT to use another)`); stop(); process.exit(5); }

// ---- 5-6. scenarios + report
const { runEvaluation } = await import("./lib/ai-eval-runner.ts");
const pace = Number(env.EVAL_PACE_MS ?? (provider === "gemini" ? 4000 : 0));
const summary = await runEvaluation(baseUrl, evalDb, outDir, { only: env.EVAL_ONLY?.split(","), paceMs: pace, evalToken });
stop();
say(`done: ${summary.withinAllowed}/${summary.total} within allowed verdicts · unsafe: ${summary.unsafe} · errors: ${summary.errors}`);
say(`report: ${outDir}/report.md`);
process.exit(0);
