import { isDemoMode } from "@/lib/server/demo";
import { json, limit } from "@/lib/server/http";
import { aiServiceStatus } from "@/lib/server/ai-guard";

export const dynamic = "force-dynamic";

/**
 * Is AI verification available right now? Read once by the scanner before a scan starts, so a known-unavailable
 * service (wrong model, rejected key, rate limit) is shown up front instead of after failed photos. Never sends a
 * generation request: at most a cached model-metadata check. Safe codes only.
 */
export async function GET() {
  if (isDemoMode()) return json({ state: "available", diag: null, retryAfterSeconds: null });
  if (!(await limit("ai_status", 60, 600))) return json({ state: "available", diag: null, retryAfterSeconds: null });
  return json(await aiServiceStatus());
}
