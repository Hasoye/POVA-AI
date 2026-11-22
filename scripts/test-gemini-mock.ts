// End-to-end check of the Gemini adapter INSIDE the real app, without a real key:
// a local mock of the Gemini generateContent endpoint validates the request shape and returns schema-shaped JSON,
// then `npm run eval:ai` runs selected scenarios through the full pipeline against it.
import { spawn } from "node:child_process";
import { createServer } from "node:http";

const KEY = `mock-key-${Date.now()}`;
const problems: string[] = [];
let frames = 0, compares = 0;
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const fail = (m: string) => { problems.push(m); res.writeHead(400).end(JSON.stringify({ error: { message: m } })); };
    if (req.method !== "POST" || !/^\/v1beta\/models\/gemini-2\.5-flash:generateContent$/.test(req.url ?? "")) return fail(`bad url ${req.url}`);
    if (req.headers["x-goog-api-key"] !== KEY) return fail("missing/incorrect x-goog-api-key header");
    if ((req.url ?? "").includes("key=")) return fail("key in URL");
    const b = JSON.parse(body) as { systemInstruction?: { parts: { text: string }[] }; contents: { parts: { text?: string; inline_data?: { mime_type: string; data: string } }[] }[]; generationConfig?: { responseMimeType?: string; responseJsonSchema?: Record<string, unknown> } };
    if (b.generationConfig?.responseMimeType !== "application/json" || !b.generationConfig.responseJsonSchema) return fail("structured output not requested");
    if (JSON.stringify(b.generationConfig.responseJsonSchema).match(/"anyOf"|"const"/)) return fail("unsupported schema keywords sent");
    const parts = b.contents[0]?.parts ?? [];
    if (!parts.some((p) => p.inline_data?.mime_type === "image/jpeg" && (p.inline_data.data.length ?? 0) > 1000)) return fail("no inline image");
    const system = b.systemInstruction?.parts[0]?.text ?? "";
    let out: unknown;
    if (system.includes("ONE photo")) {
      frames++;
      const front = (parts.find((p) => p.text)?.text ?? "").includes("show_front");
      out = { issues: [], found: front ? ["product_identity", "packaging"] : ["barcode", "manufacturer", "batch_expiry"], packagingType: "box_carton",
              barcode: front ? null : "6151100000017", observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" } };
    } else {
      compares++;
      const data = JSON.parse((parts.at(-1)?.text ?? "").split("\n").slice(1).join("\n")) as { packagingVersions: { id: string; state: string; referenceIds: string[] }[] };
      const scanIds = parts.filter((p) => p.text?.startsWith("SCAN IMAGE id=")).map((p) => (p.text as string).slice(14));
      const refImgs = parts.filter((p) => p.text?.startsWith("TRUSTED REFERENCE IMAGE")).length;
      if (!refImgs) problems.push("no trusted reference images sent to compare");
      out = { schemaVersion: "1", evidenceQuality: "good", groupsCompared: ["identity", "packaging", "text", "production"],
        versionComparisons: data.packagingVersions.map((v) => ({ packagingVersionId: v.id, referenceIds: v.referenceIds, match: v.state === "current" ? "strong" : "partial",
          mismatches: v.state === "current" ? [] : [{ group: "packaging", field: "colors", observed: "blue band", expected: "green band", aiSeverity: "moderate", imageIds: scanIds }] })),
        counterfeitMatches: [], textAgreement: "strong", alternativeExplanations: ["2025 design differs in colour only"], proposedAssessment: "strong_match", confidence: "high", recommendedNextCapture: null };
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "…", thought: true }, { text: JSON.stringify(out) }] }, finishReason: "STOP" }] }));
  });
});
await new Promise<void>((r) => server.listen(3399, "127.0.0.1", () => r()));
// Async child: the mock server lives in this process and must keep serving while the evaluation runs.
const child = spawn(process.execPath, ["scripts/eval-ai.ts"], {
  env: { ...process.env, AI_PROVIDER: "gemini", AI_MODEL_ID: "gemini-2.5-flash", AI_PROVIDER_API_KEY: KEY, GEMINI_API_BASE_URL: "http://127.0.0.1:3399/v1beta/models",
         EVAL_ONLY: "01-genuine,03-older", EVAL_PACE_MS: "0", EVAL_SKIP_BUILD: process.env.EVAL_SKIP_BUILD ?? "0", EVAL_PORT: "3301" }
});
let output = "";
child.stdout.on("data", (d) => (output += d));
child.stderr.on("data", (d) => (output += d));
await new Promise((r) => child.on("close", r));
server.close();
console.log(output.split("\n").filter((l) => l.startsWith("[eval:ai]") || /^\d\d-/.test(l)).join("\n"));
if (output.includes(KEY)) problems.push("API key appeared in output");
if (!/01-genuine … strong_match \(ok\)/.test(output)) problems.push("01-genuine did not reach Strong Match through the Gemini adapter");
if (!/03-older … strong_match \(ok\)/.test(output) && !/03-older … review_recommended/.test(output)) problems.push("03-older unexpected");
if (!frames || !compares) problems.push(`mock received frames=${frames} compares=${compares}`);
const { readFileSync } = await import("node:fs");
if (readFileSync("test-results/ai-eval/gemini/report.md", "utf8").includes(KEY)) problems.push("API key appeared in the report");
console.log(`mock Gemini: ${frames} frame + ${compares} compare requests`);
if (problems.length) { console.error("FAIL:\n- " + problems.join("\n- ")); process.exit(1); }
console.log("Gemini adapter end-to-end (mock network): OK");
