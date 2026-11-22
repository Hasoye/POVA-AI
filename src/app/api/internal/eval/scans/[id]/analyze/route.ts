import { createHash, timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/server/env";
import { accessFor, fail, json, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { evaluateScan } from "@/lib/server/scans";

export const maxDuration = 120;

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * INTERNAL, TEST-ONLY: lets the AI evaluation harness verify deliberately incomplete fictional scans.
 * Exists only when EVAL_INTERNAL_TOKEN is configured on the server (generated per run by `npm run eval:ai`,
 * refused by env validation in production) and the caller presents that secret. Otherwise it is a 404,
 * indistinguishable from a missing route. The public user route (/api/scans/:id/analyze) never reads it.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const env = serverEnv();
  const token = env.EVAL_INTERNAL_TOKEN;
  if (env.APP_ENV === "production" || !token) return fail(404, "not_found");
  if (!timingSafeEqual(digest(req.headers.get("x-pova-eval-token") ?? ""), digest(token))) return fail(404, "not_found");
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  try {
    return json(await evaluateScan(id, await accessFor(id)));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
