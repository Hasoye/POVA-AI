/**
 * LOCAL TEST ONLY — a minimal Supabase Auth (GoTrue) stand-in for BUG-02 session-refresh tests
 * (scripts/e2e-auth-refresh.sh). It speaks the subset of the GoTrue HTTP API that @supabase/supabase-js uses here:
 * email OTP (/otp, /verify), refresh-token grant (/token?grant_type=refresh_token), /user, /logout. Behaviour that
 * matters for BUG-02 follows Supabase Auth: refresh tokens ROTATE (each is single-use); re-using a spent token within
 * a short reuse interval returns the session already issued for it (concurrent requests), after it is refused with
 * "Invalid Refresh Token: Already Used". Access tokens are HS256 JWTs whose expiry /user enforces.
 *
 * Control endpoints (test only): GET /__stats, POST /__config {loginTtl, refreshTtl, reuseIntervalMs},
 * POST /__revoke-all, GET /__otp?email=. Users are looked up in (or added to) the local test database's auth.users,
 * so the app's role checks run against real rows. Never point anything real at this.
 */
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import postgres from "postgres";

const PORT = Number(process.env.FAKE_GOTRUE_PORT ?? 54329);
const SECRET = randomBytes(32).toString("hex");
const sql = postgres(process.env.DATABASE_URL ?? "", { max: 2 });

const cfg = { loginTtl: 3600, refreshTtl: 3600, reuseIntervalMs: 10_000 };
const stats = { refreshCalls: 0, refreshOk: 0, refreshReuseWithinInterval: 0, refreshRejected: 0, userCalls: 0, userRejected: 0, verify: 0, logout: 0 };
const otps = new Map<string, string>();
type Rt = { userId: string; email: string; usedAt: number | null; child: Session | null; revoked: boolean };
const refreshTokens = new Map<string, Rt>();
type Session = Record<string, unknown>;

const b64 = (v: Buffer | string) => Buffer.from(v).toString("base64url");
function jwt(claims: Record<string, unknown>) {
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify(claims));
  return `${head}.${body}.${createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
function verifyJwt(token: string): Record<string, unknown> | null {
  const [h, b, s] = token.split(".");
  if (!h || !b || !s || createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url") !== s) return null;
  const claims = JSON.parse(Buffer.from(b, "base64url").toString()) as Record<string, unknown>;
  return typeof claims.exp === "number" && claims.exp * 1000 > Date.now() ? claims : null;
}
const userJson = (id: string, email: string) => ({ id, aud: "authenticated", role: "authenticated", email, app_metadata: { provider: "email" }, user_metadata: {}, created_at: new Date(0).toISOString() });

function issue(userId: string, email: string, ttl: number): Session {
  const now = Math.floor(Date.now() / 1000);
  const refresh = randomBytes(18).toString("base64url");
  refreshTokens.set(refresh, { userId, email, usedAt: null, child: null, revoked: false });
  return {
    access_token: jwt({ sub: userId, email, role: "authenticated", aud: "authenticated", iat: now, exp: now + ttl, session_id: randomBytes(8).toString("hex") }),
    token_type: "bearer", expires_in: ttl, expires_at: now + ttl, refresh_token: refresh, user: userJson(userId, email)
  };
}
async function userIdFor(email: string) {
  const [u] = await sql<{ id: string }[]>`select id from auth.users where lower(email) = lower(${email})`;
  if (u) return u.id;
  const [created] = await sql<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  if (!created) throw new Error("could not create user");
  return created.id;
}
const send = (res: ServerResponse, status: number, body?: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const fail = (res: ServerResponse, status: number, code: string, msg: string) => send(res, status, { code: status, error_code: code, msg });
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const c of req) raw += c;
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    const p = url.pathname.replace(/^\/auth\/v1/, "");
    if (p === "/__stats") return send(res, 200, { ...stats, cfg });
    if (p === "/__config") { Object.assign(cfg, await body(req)); return send(res, 200, cfg); }
    if (p === "/__revoke-all") { for (const t of refreshTokens.values()) t.revoked = true; return send(res, 200, {}); }
    if (p === "/__otp") return send(res, otps.has(url.searchParams.get("email") ?? "") ? 200 : 404, { code: otps.get(url.searchParams.get("email") ?? "") });
    if (p === "/otp" && req.method === "POST") {
      const b = await body(req);
      const email = String(b.email ?? "").toLowerCase();
      if (!email) return fail(res, 400, "validation_failed", "email required");
      otps.set(email, String(randomInt(0, 1_000_000)).padStart(6, "0"));
      return send(res, 200, {});
    }
    if (p === "/verify" && req.method === "POST") {
      const b = await body(req);
      const email = String(b.email ?? "").toLowerCase();
      if (!email || otps.get(email) !== b.token) return fail(res, 403, "otp_expired", "Token has expired or is invalid");
      otps.delete(email);
      stats.verify++;
      return send(res, 200, issue(await userIdFor(email), email, cfg.loginTtl));
    }
    if (p === "/token" && url.searchParams.get("grant_type") === "refresh_token") {
      stats.refreshCalls++;
      const token = String((await body(req)).refresh_token ?? "");
      const rt = refreshTokens.get(token);
      if (!rt || rt.revoked) { stats.refreshRejected++; return fail(res, 400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found"); }
      if (rt.usedAt !== null) {
        if (rt.child && Date.now() - rt.usedAt < cfg.reuseIntervalMs) { stats.refreshReuseWithinInterval++; return send(res, 200, rt.child); }
        stats.refreshRejected++;
        return fail(res, 400, "refresh_token_already_used", "Invalid Refresh Token: Already Used");
      }
      rt.usedAt = Date.now();
      rt.child = issue(rt.userId, rt.email, cfg.refreshTtl);
      stats.refreshOk++;
      return send(res, 200, rt.child);
    }
    if (p === "/user" && req.method === "GET") {
      stats.userCalls++;
      const claims = verifyJwt((req.headers.authorization ?? "").replace(/^Bearer /i, ""));
      if (!claims) { stats.userRejected++; return fail(res, 403, "bad_jwt", "invalid JWT: token is expired or invalid"); }
      return send(res, 200, userJson(String(claims.sub), String(claims.email)));
    }
    if (p === "/logout") { stats.logout++; res.writeHead(204).end(); return; }
    if (p === "/.well-known/jwks.json") return send(res, 200, { keys: [] });
    return fail(res, 404, "not_found", `unhandled ${req.method} ${p}`);
  } catch (e) {
    return fail(res, 500, "unexpected_failure", e instanceof Error ? e.message : "error");
  }
}).listen(PORT, "127.0.0.1", () => console.log(`fake-gotrue listening on ${PORT}`));
