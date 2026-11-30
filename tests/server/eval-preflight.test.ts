import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseEnv } from "../../scripts/lib/envfile.ts";

const dir = mkdtempSync(path.join(tmpdir(), "pova-eval-"));
function preflight(fileText: string) {
  const file = path.join(dir, `${Math.random()}.env`);
  writeFileSync(file, fileText);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && !["AI_PROVIDER_API_KEY", "AI_MODEL_ID", "AI_PROVIDER", "EVAL_DRY"].includes(k)) env[k] = v;
  }
  return spawnSync(process.execPath, ["scripts/eval-ai.ts"], { encoding: "utf8", env: { ...env, EVAL_ENV_FILE: file, EVAL_PREFLIGHT_ONLY: "1" } as unknown as NodeJS.ProcessEnv });
}

describe(".env.local parsing (Windows-friendly)", () => {
  it("handles CRLF, quotes, comments and export", () => {
    expect(parseEnv('# c\r\nAI_MODEL_ID=gemini-3.5-flash-lite\r\nexport A="x y"\r\nB=\'z\'\r\nC=v # trailing\r\n')).toEqual({ AI_MODEL_ID: "gemini-3.5-flash-lite", A: "x y", B: "z", C: "v" });
  });
});

describe("npm run eval:ai preflight (never prints secrets)", () => {
  it("fails safely with exit code 2 and the variable name when the key is missing", () => {
    const r = preflight("AI_MODEL_ID=gemini-3.5-flash-lite\r\n");
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("AI_PROVIDER_API_KEY: MISSING");
    expect(r.stdout).toContain("Nothing was changed");
  });

  it("detects Gemini from .env.local and never echoes the key", () => {
    const secret = `sk-test-${Date.now()}-do-not-print`;
    const r = preflight(`AI_MODEL_ID=gemini-3.5-flash-lite\r\nAI_PROVIDER_API_KEY="${secret}"\r\n`);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("provider: gemini");
    expect(`${r.stdout}${r.stderr}`).not.toContain(secret);
  });
});
