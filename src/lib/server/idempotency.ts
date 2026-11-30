import "server-only";

/**
 * Idempotency for photo submissions: the scanner sends one key per capture. A repeat of the same key (network retry,
 * double tap, re-sent request) gets the first answer back — or "in progress" — and never a second AI request.
 * In-process and short-lived (5 minutes, at most 1,000 entries): it protects against repeats from one client against
 * one server. The durable budgets in ai-guard.ts are what bound usage across restarts and instances.
 */
type Entry = { state: "pending"; at: number } | { state: "done"; at: number; status: number; body: unknown };
const TTL_MS = 5 * 60_000;
const MAX = 1000;
const entries = new Map<string, Entry>();

function prune(now: number) {
  for (const [k, e] of entries) if (now - e.at > TTL_MS) entries.delete(k);
  while (entries.size > MAX) entries.delete(entries.keys().next().value as string);
}

/** null = new (now pending); otherwise what to answer with. */
export function claimIdempotencyKey(key: string): Entry | null {
  const now = Date.now();
  prune(now);
  const e = entries.get(key);
  if (e) return e;
  entries.set(key, { state: "pending", at: now });
  return null;
}
export function settleIdempotencyKey(key: string, status: number, body: unknown) {
  entries.set(key, { state: "done", at: Date.now(), status, body });
}
/** A failed request may be retried with the same key only after an explicit new attempt (the client sends a new key). */
export function releaseIdempotencyKey(key: string) {
  entries.delete(key);
}
