import "server-only";

/**
 * GAME AVAILABILITY SWITCH — server configuration only (Phase 39).
 *
 * "Spot the original" (Phase 38) is complete but not launched. It is OFF unless the server environment says exactly
 * GAME_ENABLED=true. Missing, "false", empty, "TRUE", "1", "yes" or anything else → off. Nothing a browser sends
 * (query string, cookies, local storage, request body, headers) is consulted, and it is read at request time on the
 * server only (never NEXT_PUBLIC_, never in a client bundle).
 *
 * While off, the /game page redirects to the homepage before rendering anything and every /api/game/* endpoint
 * answers 404 {"error":"game_unavailable"} before reading the request, the session, the database, the rate limiter
 * or the question bank — so the game needs no database migration to stay safely off.
 * (GAME_ENABLED is not a secret, so reading it outside env.ts is allowed, like DEMO_MODE.)
 */
export function parseGameEnabled(value: string | undefined): boolean {
  return value === "true";
}

export function isGameEnabled(): boolean {
  return parseGameEnabled(process.env.GAME_ENABLED);
}

/** The one response every game endpoint gives while the game is off. */
export function gameUnavailable(): Response {
  return Response.json({ error: "game_unavailable" }, { status: 404, headers: { "cache-control": "no-store" } });
}
