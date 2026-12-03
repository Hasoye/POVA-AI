import { gameUnavailable, isGameEnabled } from "@/lib/server/game-flag";
import { isDemoMode, demoJson } from "@/lib/server/demo";
import { auth } from "@/lib/server/auth";
import { fail, json, limit } from "@/lib/server/http";
import { getProfile } from "@/lib/server/profile";

// The availability switch is read on every request.
export const dynamic = "force-dynamic";

/**
 * GET /api/game/state — the player's saved points/streaks and rank (registered players) and the leaderboard
 * (usernames and points only — never emails or ids). Guests get mode "guest" and keep their own device score.
 */
export async function GET() {
  if (!isGameEnabled()) return gameUnavailable(); // first: no session, database, rate limit or question bank while off
  const { DEMO_STATE, gameState } = await import("@/lib/server/game");
  if (isDemoMode()) return demoJson(DEMO_STATE);
  if (!(await limit("game-state", 300, 60))) return fail(429, "rate_limited");
  const userId = await auth().currentUserId();
  const profile = userId ? await getProfile(userId) : null;
  return json(await gameState(userId, profile?.username ?? null));
}
