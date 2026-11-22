import "server-only";
import { asUser } from "./db";

export type ProfileResult = { ok: true; username: string } | { ok: false; reason: "username_taken" | "invalid_username" };

/** Reserves the username only after OTP verification; returning users keep their existing one (decisions.md #6). */
export async function completeProfile(userId: string, username: string): Promise<ProfileResult> {
  try {
    return await asUser(userId, async (tx) => {
      const [p] = await tx<{ username: string }[]>`select (public.complete_profile(${username})).username as username`;
      return p ? { ok: true as const, username: p.username } : { ok: false as const, reason: "invalid_username" as const };
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("username_taken")) return { ok: false, reason: "username_taken" };
    if (msg.includes("check constraint")) return { ok: false, reason: "invalid_username" };
    throw e;
  }
}

export async function getProfile(userId: string): Promise<{ username: string } | null> {
  return asUser(userId, async (tx) => {
    const [p] = await tx<{ username: string }[]>`select username from public.profiles where id = ${userId}`;
    return p ?? null;
  });
}
