/**
 * Product Not Found form drafts (browser sessionStorage, this tab only).
 *
 * Privacy (Phase 40A release candidate): only the product name and manufacturer are kept — never the notification
 * email or photos. A draft belongs to ONE account and ONE scan: the key carries an opaque per-account tag computed on
 * the server (HMAC of the user id; the id itself is never stored), so after an account change in the same tab the
 * previous account's drafts are deleted, not shown. Drafts expire after 24 hours and are removed when the request is
 * saved or already exists, when the person clears the form's fields, and on sign-out (SignOutButton).
 */
const PREFIX = "pova:request-draft:v2:";
const LEGACY_PREFIX = "pova:request-draft:";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export interface RequestDraft { p: string; m: string }

function store(): Storage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}
const keyOf = (owner: string, scanId: string) => `${PREFIX}${owner}:${scanId}`;
function keys(s: Storage): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(LEGACY_PREFIX)) out.push(k); }
  return out;
}

/** Reads this account's draft for this scan, and deletes every draft of other accounts, expired or legacy ones. */
export function readRequestDraft(owner: string, scanId: string, now = Date.now()): RequestDraft | null {
  const s = store();
  if (!s) return null;
  let found: RequestDraft | null = null;
  for (const k of keys(s)) {
    if (!k.startsWith(`${PREFIX}${owner}:`)) { s.removeItem(k); continue; } // another account's (or legacy) draft
    try {
      const d = JSON.parse(s.getItem(k) ?? "null") as { p?: unknown; m?: unknown; t?: unknown } | null;
      if (!d || typeof d.t !== "number" || now - d.t > MAX_AGE_MS) { s.removeItem(k); continue; }
      if (k === keyOf(owner, scanId) && typeof d.p === "string" && typeof d.m === "string") found = { p: d.p, m: d.m };
    } catch { s.removeItem(k); }
  }
  return found;
}

export function saveRequestDraft(owner: string, scanId: string, d: RequestDraft, now = Date.now()) {
  const s = store();
  if (!s) return;
  try {
    if (!d.p.trim() && !d.m.trim()) s.removeItem(keyOf(owner, scanId));
    else s.setItem(keyOf(owner, scanId), JSON.stringify({ p: d.p.slice(0, 160), m: d.m.slice(0, 160), t: now }));
  } catch { /* storage full or unavailable: drafts are a convenience only */ }
}

export function clearRequestDraft(owner: string, scanId: string) {
  try { store()?.removeItem(keyOf(owner, scanId)); } catch { /* best effort */ }
}

/** Sign-out: no product request draft survives in this tab. */
export function clearAllRequestDrafts() {
  const s = store();
  if (!s) return;
  try { for (const k of keys(s)) s.removeItem(k); } catch { /* best effort */ }
}
