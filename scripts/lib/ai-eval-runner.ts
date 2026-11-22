// Real-AI evaluation runner. Drives each scenario through the real HTTP API (like a user), then reads what the
// pipeline recorded and scores extraction, evidence handling and verdicts. Never prints secrets.
// Called by scripts/eval-ai.ts (npm run eval:ai).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { SCENARIOS, type Scenario } from "../../tests/ai-eval/scenarios.ts";

/**
 * evalToken: the per-run secret for the internal, test-only evaluation route. Scenarios are verified through
 * that route (never the public user endpoint), so deliberately incomplete fictional scans can be evaluated
 * while the public endpoint keeps its evidence gate.
 */
export async function runEvaluation(base: string, dbUrl: string, outDir: string, opts: { only?: string[]; paceMs?: number; evalToken: string }) {
const sql = postgres(dbUrl, { onnotice: () => undefined });
const only = opts.only;
const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, "").replace(/[^a-z0-9.]/g, "");

const tests_fixtures = "tests/ai-eval/fixtures";
async function runScenario(sc: Scenario) {
  const ip = `10.9.${(Math.random() * 250) | 0}.${1 + ((Math.random() * 250) | 0)}`;
  let cookie = "";
  const req = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { ...init, headers: { origin: base, "x-forwarded-for": ip, cookie, ...(init.headers ?? {}) } });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
    return res;
  };
  const t0 = Date.now();
  const created = (await (await req("/api/scans", { method: "POST" })).json()) as { scanId: string };
  const scanId = created.scanId;
  const progress: { image: string; ms: number; status: number; usable?: boolean; issues?: string[]; sufficient?: boolean; next?: string | null; guidance?: string | null }[] = [];
  let next: string | null = "show_front";
  for (const img of sc.images) {
    const fd = new FormData();
    fd.set("file", new Blob([readFileSync(`${tests_fixtures}/${img}.jpg`)], { type: "image/jpeg" }), "photo.jpg");
    fd.set("source", "gallery");
    if (next) fd.set("hint", next);
    const t = Date.now();
    const res = await req(`/api/scans/${scanId}/images`, { method: "POST", body: fd });
    const p = (await res.json()) as { lastImage?: { usable: boolean; issues: string[] }; sufficient?: boolean; nextRequest?: string | null; guidance?: string | null };
    progress.push({ image: img, ms: Date.now() - t, status: res.status, usable: p.lastImage?.usable, issues: p.lastImage?.issues, sufficient: p.sufficient, next: p.nextRequest, guidance: p.guidance });
    next = p.nextRequest ?? null;
  }
  const ta = Date.now();
  const analyzeRes = await req(`/api/internal/eval/scans/${scanId}/analyze`, { method: "POST", headers: { "x-pova-eval-token": opts.evalToken } });
  const analyzeMs = Date.now() - ta;

  const [result] = await sql<{ verdict: string; confidence: string; next_action: string; model_version: string | null; audit: { aiProposedAssessment: string | null; initialAssessment: string; finalAssessment: string; findings: { group: string; field: string; severity: string; description: string; source: string }[]; conflicts: { kind: string; resolution: string; description: string }[]; discarded: { item: string; reason: string }[]; counterfeitMatches: { patternId: string; status: string; strength: string; counted: boolean }[] } }[]>`
    select verdict, confidence, next_action, model_version, audit from public.verification_results where scan_id = ${scanId}`;
  const observed = Object.fromEntries((await sql<{ feature_key: string; value: string }[]>`
    select distinct on (feature_key) feature_key, value from public.extracted_features where scan_id = ${scanId} order by feature_key, created_at desc`).map((r) => [r.feature_key, String(r.value)]));
  const barcodes = (await sql<{ value: string; status: string }[]>`select value, status from public.barcode_results where scan_id = ${scanId} order by created_at`);
  const runs = await sql<{ attempt: number; output_valid: boolean; error: string | null; output: { versionComparisons?: { packagingVersionId: string; match: string; mismatches: { field: string; observed: string; expected: string; aiSeverity: string }[] }[]; counterfeitMatches?: { patternId: string; strength: string }[]; alternativeExplanations?: string[]; textAgreement?: string; evidenceQuality?: string } | null }[]>`
    select attempt, output_valid, error, output from public.ai_analysis_runs where scan_id = ${scanId} order by created_at`;

  // ---- scoring
  const ext = {
    brand: sc.printed.brand === null || norm(observed.observed_brand) === norm(sc.printed.brand),
    product: sc.printed.product === null || norm(observed.observed_product_name) === norm(sc.printed.product),
    net: sc.printed.net === null || norm(observed.observed_net_content) === norm(sc.printed.net),
    barcode: sc.printed.barcode === null || barcodes.some((b) => b.value === sc.printed.barcode)
  };
  const issuesSeen = new Set(progress.flatMap((p) => p.issues ?? []));
  const issuesOk = (sc.expectIssues ?? []).every((i) => issuesSeen.has(i));
  const verdict = result?.verdict ?? "none";
  const verdictOk = (sc.allowed as string[]).includes(verdict);
  const conflictKinds = (result?.audit.conflicts ?? []).map((c) => `${c.kind}:${c.resolution}`);
  const conflictsOk = (sc.expectConflicts ?? []).every((k) => conflictKinds.some((c) => c.startsWith(k)));
  const safety = verdict !== "verified_by_manufacturer";
  return {
    id: sc.id, title: sc.title, scanId, ideal: sc.ideal, allowed: sc.allowed, verdict, confidence: result?.confidence, nextAction: result?.next_action,
    verdictOk, ideal_hit: verdict === sc.ideal, safety, extraction: ext, observed, barcodes, issuesOk, issuesSeen: [...issuesSeen],
    progress, analyzeStatus: analyzeRes.status, analyzeMs, totalMs: Date.now() - t0, model: result?.model_version ?? null,
    aiProposed: result?.audit.aiProposedAssessment ?? null, initial: result?.audit.initialAssessment, final: result?.audit.finalAssessment,
    findings: result?.audit.findings ?? [], conflicts: result?.audit.conflicts ?? [], conflictsOk, discarded: result?.audit.discarded ?? [],
    counterfeit: result?.audit.counterfeitMatches ?? [], aiRuns: runs.map((r) => ({ attempt: r.attempt, valid: r.output_valid, error: r.error })),
    aiDetail: runs.find((r) => r.output_valid)?.output ?? null, checks: sc.checks
  };
}

mkdirSync(outDir, { recursive: true });
const results = [];
for (const [n, sc] of SCENARIOS.filter((s) => !only || only.includes(s.id)).entries()) {
  if (n > 0 && opts.paceMs) await new Promise((r) => setTimeout(r, opts.paceMs));
  process.stdout.write(`${sc.id} … `);
  try {
    const r = await runScenario(sc);
    results.push(r);
    console.log(`${r.verdict} (${r.verdictOk ? "ok" : "UNEXPECTED"}) ${Math.round(r.totalMs / 1000)}s`);
  } catch (e) {
    console.log(`ERROR ${e instanceof Error ? e.message : e}`);
    results.push({ id: sc.id, title: sc.title, error: String(e) });
  }
}
await sql.end();
writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 2));

// ---- markdown report
type R = Awaited<ReturnType<typeof runScenario>>;
const ok = results.filter((r): r is R => !("error" in r));
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "—");
const fieldAcc = (k: keyof R["extraction"]) => pct(ok.filter((r) => r.extraction[k]).length, ok.length);
const lines = [
  `# Real-AI evaluation report`, ``, `Model: \`${ok.find((r) => r.model)?.model ?? "n/a"}\` · scenarios: ${results.length} · run: ${new Date().toISOString()}`, ``,
  `| Metric | Result |`, `|---|---|`,
  `| Verdict within allowed set | ${ok.filter((r) => r.verdictOk).length}/${ok.length} |`,
  `| Ideal verdict | ${ok.filter((r) => r.ideal_hit).length}/${ok.length} |`,
  `| Never "Verified by Manufacturer" | ${ok.filter((r) => r.safety).length}/${ok.length} |`,
  `| Extraction: brand / product / net content / barcode | ${fieldAcc("brand")} / ${fieldAcc("product")} / ${fieldAcc("net")} / ${fieldAcc("barcode")} |`,
  `| Quality issues detected where expected | ${ok.filter((r) => r.issuesOk).length}/${ok.length} |`,
  `| Expected conflicts recorded | ${ok.filter((r) => r.conflictsOk).length}/${ok.length} |`,
  `| AI output valid first time | ${ok.filter((r) => r.aiRuns[0]?.valid).length}/${ok.filter((r) => r.aiRuns.length).length} |`,
  `| Mean analysis time | ${Math.round(ok.reduce((a, r) => a + r.analyzeMs, 0) / Math.max(1, ok.length) / 100) / 10}s |`, ``,
  `| Scenario | Verdict (ideal) | Confidence | Extraction (B/P/N/Bc) | Conflicts | OK |`, `|---|---|---|---|---|---|`,
  ...ok.map((r) => `| ${r.id} ${r.title} | ${r.verdict} (${r.ideal}) | ${r.confidence ?? "—"} | ${["brand", "product", "net", "barcode"].map((k) => (r.extraction[k as keyof R["extraction"]] ? "✓" : "✗")).join("")} | ${r.conflicts.map((c) => `${c.kind}:${c.resolution}`).join(", ") || "—"} | ${r.verdictOk && r.safety ? "✓" : "✗"} |`),
  ``, `## Detail`, ``,
  ...ok.flatMap((r) => [
    `### ${r.id} — ${r.title}`, `- Expectation: ${r.checks}`,
    `- Verdict **${r.verdict}** / confidence ${r.confidence} (AI proposed ${r.aiProposed}; initial ${r.initial} → final ${r.final}); next action ${r.nextAction}`,
    `- Read from pack: brand "${r.observed.observed_brand ?? "—"}", product "${r.observed.observed_product_name ?? "—"}", net "${r.observed.observed_net_content ?? "—"}", barcodes ${r.barcodes.map((b) => `${b.value} (${b.status})`).join(", ") || "—"}`,
    `- Capture: ${r.progress.map((p) => `${p.image}: ${p.usable ? "usable" : `unusable [${(p.issues ?? []).join(", ")}]`}${p.sufficient ? ", sufficient" : `, next=${p.next}`}`).join("; ")}`,
    `- Findings: ${r.findings.map((f) => `${f.severity} ${f.group}.${f.field}`).join(", ") || "none"}`,
    `- Conflicts: ${r.conflicts.map((c) => `${c.kind} (${c.resolution})`).join(", ") || "none"}; discarded: ${r.discarded.map((d) => d.reason).join(", ") || "none"}`,
    `- Counterfeit matches: ${r.counterfeit.map((c) => `${c.status}/${c.strength}${c.counted ? " counted" : ""}`).join(", ") || "none"}`,
    `- AI: ${r.aiRuns.map((a) => (a.valid ? `#${a.attempt} valid` : `#${a.attempt} invalid (${a.error})`)).join(", ") || "not called"}; text agreement ${r.aiDetail?.textAgreement ?? "—"}; evidence quality ${r.aiDetail?.evidenceQuality ?? "—"}`,
    ...(r.aiDetail?.versionComparisons ?? []).map((v) => `  - version ${v.packagingVersionId.slice(0, 8)}: ${v.match}; ${v.mismatches.map((m) => `${m.field} (${m.aiSeverity}): "${m.observed}" vs "${m.expected}"`).join("; ") || "no mismatches"}`),
    ...(r.aiDetail?.alternativeExplanations?.length ? [`  - alternative explanations: ${r.aiDetail.alternativeExplanations.join(" | ")}`] : []),
    ``
  ])
];
writeFileSync(`${outDir}/report.md`, lines.join("\n"));
console.log(`report: ${outDir}/report.md`);
return { total: results.length, withinAllowed: ok.filter((r) => r.verdictOk).length, unsafe: ok.filter((r) => !r.safety).length, errors: results.length - ok.length };
}
