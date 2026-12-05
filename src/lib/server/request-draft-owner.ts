import "server-only";
import { createHmac } from "node:crypto";
import { serverEnv } from "./env";

/** Opaque per-account tag for browser drafts (src/lib/request-draft.ts): not the user id, not reversible. */
export function requestDraftOwner(userId: string): string {
  return createHmac("sha256", serverEnv().SESSION_SECRET).update(`request-draft:${userId}`).digest("base64url").slice(0, 22);
}
