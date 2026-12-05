import "server-only";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { db } from "./db";
import { serverEnv } from "./env";

/**
 * OTP authentication (PRD §6): phone or email, 6-digit code, no passwords.
 * Production: Supabase Auth (signInWithOtp / verifyOtp) with its session cookies.
 * Development/test: an in-process OTP stand-in with a signed session cookie.
 */
export type OtpTarget = { channel: "phone"; value: string } | { channel: "email"; value: string };
export type VerifyResult = { ok: true; userId: string } | { ok: false; reason: "invalid_code" | "expired" | "provider_error" };

export interface AuthProvider {
  sendOtp(target: OtpTarget): Promise<{ ok: boolean }>;
  verifyOtp(target: OtpTarget, code: string): Promise<VerifyResult>;
  currentUserId(): Promise<string | null>;
  signOut(): Promise<void>;
}

// ---------------------------------------------------------------- Supabase (production)
/**
 * A new Supabase server client per call (never shared between requests or users).
 *
 * Cookie writes (a refreshed session after verifyOtp / refresh, or sign-out) succeed in route handlers and server
 * actions. In a Server Component render Next.js forbids them: there the session was already refreshed by the Proxy
 * (src/proxy.ts → supabase-session.ts) before rendering, so the token is fresh and no write is needed. If a render
 * ever does need one (the Proxy could not refresh, e.g. the auth server was unreachable), the write is skipped instead
 * of throwing inside the auth client — that throw was BUG-02's unhandled error — and the Proxy refreshes it on the
 * next request. Only the fact is logged, never cookie or token values.
 */
async function supabaseServer() {
  const env = serverEnv();
  const store = await cookies();
  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL ?? "", env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const c of list) store.set(c.name, c.value, c.options);
        } catch {
          console.warn(`[auth] session cookies not written during render (${list.length} cookie(s)); the proxy refreshes them on the next request`);
        }
      }
    }
  });
}

const supabaseAuth: AuthProvider = {
  async sendOtp(t) {
    const sb = await supabaseServer();
    const { error } =
      t.channel === "phone"
        ? await sb.auth.signInWithOtp({ phone: t.value, options: { shouldCreateUser: true } })
        : await sb.auth.signInWithOtp({ email: t.value, options: { shouldCreateUser: true } });
    return { ok: !error };
  },
  async verifyOtp(t, code) {
    const sb = await supabaseServer();
    const { data, error } =
      t.channel === "phone"
        ? await sb.auth.verifyOtp({ phone: t.value, token: code, type: "sms" })
        : await sb.auth.verifyOtp({ email: t.value, token: code, type: "email" });
    if (error || !data.user) return { ok: false, reason: error?.message.includes("expired") ? "expired" : "invalid_code" };
    return { ok: true, userId: data.user.id };
  },
  async currentUserId() {
    const sb = await supabaseServer();
    const { data } = await sb.auth.getUser(); // validates the JWT with Supabase
    return data.user?.id ?? null;
  },
  async signOut() {
    const sb = await supabaseServer();
    await sb.auth.signOut();
  }
};

// ---------------------------------------------------------------- Dev stand-in (never in production)
const DEV_COOKIE = "pova_dev_session";
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cookies can only be changed in route handlers / server actions; in a server component reading is enough. */
async function clearDevSession() {
  try {
    (await cookies()).delete(DEV_COOKIE);
  } catch {
    /* read-only context (server component render): the next API call clears it */
  }
}
const OTP_TTL_MS = 10 * 60 * 1000;
const devCodes = (globalThis as unknown as { __povaDevOtp?: Map<string, { code: string; exp: number; tries: number }> });
devCodes.__povaDevOtp ??= new Map();
const otpStore = devCodes.__povaDevOtp;
const key = (t: OtpTarget) => `${t.channel}:${t.value.toLowerCase()}`;

function sign(value: string): string {
  return createHmac("sha256", serverEnv().SESSION_SECRET).update(value).digest("base64url");
}

/** Dev only: lets automated tests read the code that would have been sent by SMS/email. */
export function devPeekOtp(t: OtpTarget): string | null {
  if (serverEnv().AUTH_PROVIDER !== "dev" || serverEnv().APP_ENV === "production") return null;
  return otpStore.get(key(t))?.code ?? null;
}

const devAuth: AuthProvider = {
  async sendOtp(t) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    otpStore.set(key(t), { code, exp: Date.now() + OTP_TTL_MS, tries: 0 });
    console.info(`[dev-auth] OTP for ${t.channel} ${t.value}: ${code}`);
    return { ok: true };
  },
  async verifyOtp(t, code) {
    const entry = otpStore.get(key(t));
    if (!entry) return { ok: false, reason: "expired" };
    if (Date.now() > entry.exp) {
      otpStore.delete(key(t));
      return { ok: false, reason: "expired" };
    }
    entry.tries += 1;
    const a = Buffer.from(entry.code);
    const b = Buffer.from(code.padEnd(6).slice(0, 6));
    if (entry.tries > 5 || !timingSafeEqual(a, b)) return { ok: false, reason: "invalid_code" };
    otpStore.delete(key(t));
    // Stand-in for Supabase Auth creating/finding the auth.users row.
    const col = t.channel === "phone" ? "phone" : "email";
    const sql = db();
    const [existing] = await sql<{ id: string }[]>`select id from auth.users where ${sql(col)} = ${t.value} limit 1`;
    const userId = existing?.id ?? (await sql<{ id: string }[]>`insert into auth.users ${sql({ [col]: t.value })} returning id`)[0]?.id;
    if (!userId) return { ok: false, reason: "provider_error" };
    const store = await cookies();
    store.set(DEV_COOKIE, `${userId}.${sign(userId)}`, { httpOnly: true, sameSite: "lax", secure: false, path: "/", maxAge: 60 * 60 * 24 * 30 });
    return { ok: true, userId };
  },
  async currentUserId() {
    const raw = (await cookies()).get(DEV_COOKIE)?.value;
    if (!raw) return null;
    const [id, sig] = raw.split(".");
    if (!id || !sig) return null;
    const expected = sign(id);
    if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
    // A validly signed cookie can outlive its user (e.g. the local database was rebuilt). Treat it as signed out
    // and clear it, so the pre-auth flow continues instead of failing on scans_user_id_fkey.
    const [user] = UUID_SHAPE.test(id) ? await db()<{ id: string }[]>`select id from auth.users where id = ${id}` : [];
    if (!user) {
      await clearDevSession();
      return null;
    }
    return id;
  },
  async signOut() {
    (await cookies()).delete(DEV_COOKIE);
  }
};

export function auth(): AuthProvider {
  return serverEnv().AUTH_PROVIDER === "supabase" ? supabaseAuth : devAuth;
}

// ---------------------------------------------------------------- input normalisation
/** Nigerian numbers: accepts 0803…, 803…, 234803…, +234803… → +234803… (E.164). Other +E.164 kept. */
export function normalisePhone(input: string): string | null {
  const s = input.replace(/[\s()-]/g, "");
  let e164: string;
  if (/^\+\d{8,15}$/.test(s)) e164 = s;
  else if (/^234\d{10}$/.test(s)) e164 = `+${s}`;
  else if (/^0\d{10}$/.test(s)) e164 = `+234${s.slice(1)}`;
  else if (/^[789]\d{9}$/.test(s)) e164 = `+234${s}`;
  else return null;
  if (e164.startsWith("+234") && !/^\+234[789][01]\d{8}$/.test(e164)) return null;
  return e164;
}

export function normaliseEmail(input: string): string | null {
  const s = input.trim().toLowerCase();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : null;
}

export const USERNAME_RE = /^[A-Za-z0-9_.]{3,30}$/;
