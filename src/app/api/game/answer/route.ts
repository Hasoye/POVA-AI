import { isDemoMode, demoJson, demoSameOrigin } from "@/lib/server/demo";
import { auth } from "@/lib/server/auth";
import { serverEnv } from "@/lib/server/env";
import { submitAnswer, type Choice } from "@/lib/server/game";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { readGameBody } from "@/lib/server/game-http";

/**
 * POST /api/game/answer — { round, choice: 0 | 1 }. The server checks the choice against the round it issued and
 * only then reveals the answer and explanation. Registered players: points, bonus and streaks are computed and saved
 * by the database (each round counts once; a superseded round is "stale"). Guests: correctness only — the browser
 * keeps an unverified local score. Never trusts a client-sent correct flag, points, bonus, streak or rank.
 */
export async function POST(req: Request) {
  const body = await readGameBody(req);
  const choice = body?.choice;
  if (!body || (choice !== 0 && choice !== 1) || typeof body.round !== "string") {
    return isDemoMode() ? demoJson({ error: "bad_request" }, 400) : fail(400, "bad_request");
  }
  if (isDemoMode()) {
    if (!(await demoSameOrigin())) return demoJson({ error: "bad_origin" }, 403);
    const out = await submitAnswer({ userId: null, round: body.round, choice: choice as Choice, secret: null });
    return typeof out === "string" ? demoJson({ error: out }, out === "invalid" ? 400 : 401) : demoJson(out);
  }
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const userId = await auth().currentUserId();
  if (!(await limit("game-answer", 300, 60)) || (userId && !(await limit("game-answer", 60, 60, `user:${userId}`)))) return fail(429, "rate_limited");
  const out = await submitAnswer({ userId, round: body.round, choice: choice as Choice, secret: serverEnv().SESSION_SECRET });
  if (out === "unauthorised") return fail(401, "sign_in_required");
  if (out === "invalid") return fail(400, "bad_request");
  return json(out);
}
