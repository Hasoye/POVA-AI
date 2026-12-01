import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "./auth";
import { asUser, db } from "./db";

/**
 * Admin access (PRD §40, §48). No public signup: staff roles are granted only by an admin (DB-enforced).
 * Every admin read/write runs AS the staff user, so RLS policies, integrity triggers and the audit
 * trail (actor = auth.uid()) apply exactly as designed.
 */
export interface Staff {
  userId: string;
  isAdmin: boolean;
  isReviewer: boolean;
  email: string | null;
}

/**
 * Phase 33: memoised per request (React cache) — the admin layout, the page and any nested server component each ask
 * for the staff member; the session is validated with the auth provider and the roles read ONCE per request instead of
 * once per caller. Nothing is shared between requests, and every request still validates the session itself.
 */
export const currentStaff = cache(async (): Promise<Staff | null> => {
  const userId = await auth().currentUserId();
  if (!userId) return null;
  const roles = await asUser(userId, (tx) => tx<{ role: string }[]>`select role::text as role from public.user_roles where user_id = ${userId}`);
  const isAdmin = roles.some((r) => r.role === "admin");
  const isReviewer = roles.some((r) => r.role === "reviewer");
  if (!isAdmin && !isReviewer) return null;
  const [u] = await db()<{ email: string | null }[]>`select email from auth.users where id = ${userId}`;
  return { userId, isAdmin, isReviewer, email: u?.email ?? null };
});

export async function requireStaff(): Promise<Staff> {
  const s = await currentStaff();
  if (!s) redirect("/admin/login");
  return s;
}

export async function requireAdmin(): Promise<Staff> {
  const s = await requireStaff();
  if (!s.isAdmin) redirect("/admin?error=admin_only");
  return s;
}

/** True when the email belongs to an existing staff account (server-side only; never revealed to the caller). */
export async function isStaffEmail(email: string): Promise<boolean> {
  const [r] = await db()<{ ok: boolean }[]>`
    select exists (select 1 from auth.users u join public.user_roles r on r.user_id = u.id
                   where lower(u.email) = lower(${email}) and r.role in ('admin', 'reviewer')) as ok`;
  return r?.ok === true;
}

/** Maps database guard / RLS errors to messages staff can act on. */
/** An error whose message is written for staff and is safe to show as-is (never raw database text). */
export class StaffFacingError extends Error {}

export function adminErrorMessage(e: unknown): string {
  if (e instanceof StaffFacingError) return e.message;
  const m = e instanceof Error ? e.message : String(e);
  if (m.includes("row-level security")) return "You don't have permission to do that.";
  for (const known of ["only an admin", "can only be verified by", "cannot be verified directly", "requires a reviewer", "immutable", "cannot be deleted", "actor must be", "requires an approved", "is required"]) {
    if (m.includes(known)) return m.replace(/^.*?ERROR:\s*/, "");
  }
  if (m.includes("duplicate key")) return "That already exists.";
  if (m.includes("violates check constraint") || m.includes("invalid input")) return "Some values are invalid.";
  if (m.includes("violates foreign key")) return "A referenced record doesn't exist.";
  console.error("[admin] unexpected error", m);
  return "Something went wrong.";
}
