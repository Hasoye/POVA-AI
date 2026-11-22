/**
 * Proves the AI evaluation harness can still evaluate deliberately INCOMPLETE fictional scans
 * (blurry photos; front only) through the internal test-only route — without any public-user bypass.
 * The public endpoint's rejection of the same kind of evidence is covered by tests/e2e/evidence-gate.spec.ts.
 * Usage: npm run test:eval-internal   (EVAL_SKIP_BUILD=1 to reuse an existing build)
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const INCOMPLETE = ["07-blurry", "09-incomplete"];
const child = spawn(process.execPath, ["scripts/eval-ai.ts"], {
  env: { ...process.env, EVAL_DRY: "1", EVAL_ONLY: INCOMPLETE.join(","), EVAL_PACE_MS: "0", EVAL_SKIP_BUILD: process.env.EVAL_SKIP_BUILD ?? "0", EVAL_PORT: "3302" },
  stdio: ["ignore", "pipe", "pipe"]
});
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));
const code: number = await new Promise((r) => child.on("close", (c) => r(c ?? 1)));
if (code !== 0) {
  console.error(out);
  throw new Error(`eval:ai exited with ${code}`);
}
const results = JSON.parse(readFileSync("test-results/ai-eval/dry/results.json", "utf8")) as { id: string; analyzeStatus: number; verdict: string; progress: { sufficient?: boolean }[] }[];
const fail = (m: string) => { console.error(m); process.exit(1); };
for (const id of INCOMPLETE) {
  const r = results.find((x) => x.id === id);
  if (!r) fail(`${id}: missing from results`);
  else {
    if (r.progress.some((p) => p.sufficient)) fail(`${id}: expected an incomplete scan`);
    if (r.analyzeStatus !== 200) fail(`${id}: internal evaluation route returned ${r.analyzeStatus}`);
    if (r.verdict === "none") fail(`${id}: no verdict produced`);
    if (r.verdict === "verified_by_manufacturer") fail(`${id}: unsafe verdict`);
    console.log(`${id}: incomplete scan evaluated via internal route → ${r.verdict}`);
  }
}
if (/[0-9a-f]{64}/.test(out) || /[0-9a-f]{64}/.test(readFileSync("test-results/ai-eval/dry/report.md", "utf8"))) fail("evaluation secret leaked into output");
console.log("Evaluation harness (incomplete scenarios, internal route): OK");
