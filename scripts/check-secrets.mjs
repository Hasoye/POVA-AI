// Fails if tracked/staged files look like they contain real secrets (PRD §49, §58).
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execSync("git ls-files --cached --others --exclude-standard", { encoding: "utf8" })
  .split("\n").filter(Boolean);

const forbiddenNames = /(^|\/)\.env(\.(?!example$)[^/]+)?$/;
const patterns = [
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, // JWTs (Supabase keys)
  /sk-[A-Za-z0-9_-]{24,}/,                                          // provider API keys
  /sb_secret_[A-Za-z0-9_-]{16,}/,                                   // Supabase secret keys
  /AIza[0-9A-Za-z_-]{35}/,                                          // Google API keys (Gemini)
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/
];

const problems = [];
for (const f of files) {
  if (forbiddenNames.test(f)) problems.push(`${f}: env file must not be committed`);
  if (f.startsWith("node_modules/") || f === "package-lock.json") continue;
  let text;
  try { text = readFileSync(f, "utf8"); } catch { continue; }
  for (const p of patterns) if (p.test(text)) problems.push(`${f}: matches ${p}`);
}
if (problems.length) { console.error("Secret check failed:\n" + problems.join("\n")); process.exit(1); }
console.log(`Secret check passed (${files.length} files).`);
