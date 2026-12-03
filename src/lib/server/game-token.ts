import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Guest rounds for "Spot the original". A guest has no account and nothing is stored for them, so the round is
 * carried by the browser as an ENCRYPTED, authenticated token (AES-256-GCM): the browser can neither read which
 * option is correct nor alter it. The token holds the question id, the correct option for this round's shuffle,
 * a nonce (so the browser can refuse to count the same round twice) and an expiry.
 *
 * Guest scores are still only local to the device and are never presented as verified; registered players use
 * server-side rounds (public.game_issue_round / game_submit_answer) instead.
 */
export interface GuestRound { q: string; c: 0 | 1; n: string; e: number }
export const GUEST_ROUND_TTL_MS = 2 * 60 * 60 * 1000;

const g = globalThis as unknown as { __povaGameDemoKey?: Buffer };
/** Demo mode has no SESSION_SECRET: a per-process random key (tokens simply expire with the process). */
function key(secret: string | null): Buffer {
  if (secret === null) return (g.__povaGameDemoKey ??= randomBytes(32));
  return createHash("sha256").update(`pova-game-round:v1:${secret}`).digest();
}

export function sealGuestRound(round: Omit<GuestRound, "n" | "e">, secret: string | null, now = Date.now()): { token: string; nonce: string } {
  const body: GuestRound = { ...round, n: randomBytes(12).toString("base64url"), e: now + GUEST_ROUND_TTL_MS };
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(body), "utf8"), c.final()]);
  return { token: Buffer.concat([iv, enc, c.getAuthTag()]).toString("base64url"), nonce: body.n };
}

/** Null if the token is malformed, tampered with, from another key or expired. */
export function openGuestRound(token: unknown, secret: string | null, now = Date.now()): GuestRound | null {
  if (typeof token !== "string" || token.length < 40 || token.length > 400 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const raw = Buffer.from(token, "base64url");
    const iv = raw.subarray(0, 12), tag = raw.subarray(raw.length - 16), enc = raw.subarray(12, raw.length - 16);
    const d = createDecipheriv("aes-256-gcm", key(secret), iv);
    d.setAuthTag(tag);
    const body = JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString("utf8")) as GuestRound;
    if (typeof body.q !== "string" || (body.c !== 0 && body.c !== 1) || typeof body.n !== "string" || typeof body.e !== "number") return null;
    return body.e >= now ? body : null;
  } catch {
    return null;
  }
}
