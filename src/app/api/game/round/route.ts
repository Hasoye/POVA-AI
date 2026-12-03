import { gameUnavailable, isGameEnabled } from "@/lib/server/game-flag";
import { isDemoMode, demoJson, demoSameOrigin } from "@/lib/server/demo";
import { auth } from "@/lib/server/auth";
import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { readGameBody } from "@/lib/server/game-http";

// The availability switch is read on every request.
export const dynamic = "force-dynamic";

/**
 * POST /api/game/round — the next "Spot the original" round: two product images in a random order, never the answer.
 * Body: { seen?: string[], last?: string } (ids already played this session, to avoid repeats). Registered players
 * get a server-side round (a new one supersedes their previous open round, so refreshing can't score); guests get an
 * encrypted round token. No AI, no scan, catalogue or Intelligence data is involved.
 */
export async function POST(req: Request) {
  if (!isGameEnabled()) return gameUnavailable(); // first: no body, session, database, rate limit or round while off
  const { startRound } = await import("@/lib/server/game"); // game code and question bank load only when on
  const body = await readGameBody(req);
  if (body === null) return isDemoMode() ? demoJson({ error: "bad_request" }, 400) : fail(400, "bad_request");
  if (isDemoMode()) {
    if (!(await demoSameOrigin())) return demoJson({ error: "bad_origin" }, 403);
    return demoJson(await startRound({ userId: null, seen: body.seen, last: body.last, secret: null }));
  }
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const userId = await auth().currentUserId();
  if (!(await limit("game-round", 300, 60)) || (userId && !(await limit("game-round", 60, 60, `user:${userId}`)))) return fail(429, "rate_limited");
  return json(await startRound({ userId, seen: body.seen, last: body.last, secret: serverEnv().SESSION_SECRET }));
}
