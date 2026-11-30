import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, fail, json } from "@/lib/server/http";

/**
 * DEVELOPMENT ONLY: prints the scanner's lifecycle diagnostics (src/components/scan/scan-debug.ts) in the terminal,
 * next to Next's own "✓ Compiled" / "GET /scan" lines, so a phone's reloads, remounts and camera requests can be
 * read on the computer. 404 in production. Logs only event names, small counters and timings — the client never
 * sends ids, keys, tokens or cookies, and this route re-filters anyway. Nothing is stored.
 */
const MAX_BODY = 16 * 1024;
const NAME = /^[a-z_]{1,40}$/;
const SAFE_KEY = /^[a-z_]{1,20}$/i;
const SENSITIVE = /id|key|token|cookie|auth|url|secret|session/i;

export async function POST(req: Request) {
  const env = serverEnv();
  if (env.APP_ENV === "production" || process.env.NODE_ENV === "production") return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const text = await req.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return fail(400, "bad_request");
  let events: unknown;
  try { events = (JSON.parse(text) as { events?: unknown }).events; } catch { return fail(400, "bad_request"); }
  if (!Array.isArray(events)) return fail(400, "bad_request");
  for (const raw of events.slice(0, 60)) {
    if (!raw || typeof raw !== "object") continue;
    const ev = raw as { t?: unknown; doc?: unknown; e?: unknown; d?: unknown };
    if (typeof ev.e !== "string" || !NAME.test(ev.e)) continue;
    const parts: string[] = [];
    if (ev.d && typeof ev.d === "object") {
      for (const [k, v] of Object.entries(ev.d as Record<string, unknown>).slice(0, 8)) {
        if (!SAFE_KEY.test(k) || SENSITIVE.test(k)) continue;
        if (typeof v === "number" || typeof v === "boolean" || v === null) parts.push(`${k}=${String(v)}`);
        else if (typeof v === "string") parts.push(`${k}=${v.replace(/[^\w .:/\-[\]]/g, "").slice(0, 60)}`);
      }
    }
    const doc = typeof ev.doc === "number" ? ev.doc : 0;
    const t = typeof ev.t === "number" ? Math.round(ev.t) : 0;
    console.info(`[scan-debug] doc#${doc} +${t}ms ${ev.e}${parts.length ? " " + parts.join(" ") : ""}`);
  }
  return json({ ok: true });
}
