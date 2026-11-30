"use server";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/server/admin";
import { guardedProbe, preflight, resetCircuit } from "@/lib/server/ai-guard";
import { limit } from "@/lib/server/http";

const back = (kind: "ok" | "error", msg: string) => redirect(`/admin?${kind}=${encodeURIComponent(msg)}`);

/** Model metadata only (models.get): configuration check without any generation request. */
export async function aiCheckModel() {
  await requireAdmin();
  const r = await preflight(true);
  back(r.status === "catalogue_ok" || r.status === "not_applicable" ? "ok" : "error", `Model check: ${r.status.replaceAll("_", " ")} (${r.diag}). No generation request was sent.`);
}

/** ONE explicit generation request (counted in the budget) to prove inference access. At most once per 10 minutes. */
export async function aiRunOneTest() {
  await requireAdmin();
  if (!(await limit("ai_probe", 1, 600))) back("error", "A test request was already sent in the last 10 minutes.");
  const r = await guardedProbe();
  back(r.ok ? "ok" : "error", r.ok ? "Test request succeeded: the model accepts image analysis." : `Test request failed (${r.diag}).`);
}

/** After fixing the configuration: allow requests again (the next request re-checks the model first). */
export async function aiAllowRequests() {
  await requireAdmin();
  resetCircuit();
  back("ok", "AI requests allowed again. The next request re-checks the model first.");
}
