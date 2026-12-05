import "server-only";
import postgres from "postgres";
import { serverEnv } from "./env";

/**
 * Server-side Postgres access. The connection user owns the schema, so every
 * application query runs inside a transaction that first drops to a Supabase role:
 *  - asService: role service_role (bypasses RLS, but integrity triggers still apply)
 *  - asUser:    role authenticated + JWT subject → RLS applies exactly as for the client
 * Works identically against Supabase (DATABASE_URL = pooler URL) and local Postgres.
 */
type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

const globalForDb = globalThis as unknown as { __povaSql?: Sql };

export function db(): Sql {
  globalForDb.__povaSql ??= postgres(serverEnv().DATABASE_URL, {
    max: 5,
    prepare: false, // required for Supabase transaction pooler
    idle_timeout: 20,
    onnotice: () => undefined
  });
  return globalForDb.__povaSql;
}

/*
 * Latency (Phase 32, measured): postgres.js sends a query whose parameters include a plain JS string only after a
 * separate "describe" round trip (it must learn the parameter types first), so such queries can never be pipelined —
 * every query costs two round trips to the database, one after another. With the app and the database in different
 * regions that dominated a photo's server time. Strings are sent here with the "unknown" type (705), which Postgres
 * resolves from context exactly as it does for an unspecified type (0) — the same coercions and results — but needs
 * no describe step, so independent queries issued together share one round trip. Only plain strings are changed;
 * numbers, booleans, dates, JSON, arrays and nested fragments are passed through untouched.
 */
const UNKNOWN_OID = 705;
function pipelined(tx: Tx): Tx {
  const typed = (tx as unknown as { typed: (v: unknown, oid: number) => unknown }).typed;
  return new Proxy(tx, {
    apply(target, self, args: unknown[]) {
      const [strings, ...values] = args;
      if (Array.isArray(strings) && "raw" in strings) {
        return Reflect.apply(target, self, [strings, ...values.map((v) => (typeof v === "string" ? typed(v, UNKNOWN_OID) : v))]);
      }
      return Reflect.apply(target, self, args);
    }
  });
}

/*
 * Latency: the role switch is SENT without waiting for its reply — postgres.js runs a transaction's queries in the
 * order they are executed on one connection, so the queries in fn still run after it (and if it failed, Postgres
 * aborts the transaction and every later query fails too). Saves one database round trip per transaction, which
 * matters when the app and the database are far apart (each round trip then costs tens of milliseconds).
 */
export async function asService<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db().begin(async (tx) => {
    // .execute() queues it NOW: postgres.js queries are lazy, and fn's first query must never be sent before it.
    const role = tx.unsafe("set local role service_role").execute();
    const [, out] = await Promise.all([role, fn(pipelined(tx))]);
    return out;
  }) as Promise<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function asAuthenticated<T>(userId: string, fn: (tx: Tx) => Promise<T>, snapshot: boolean): Promise<T> {
  if (!UUID.test(userId)) throw new Error("invalid user id");
  const run = async (tx: Tx) => {
    // Issued in order on the transaction's connection (see asService): role and claims first, then fn's queries.
    // .execute() queues them NOW, in this order, before fn issues anything (postgres.js queries are lazy).
    const role = tx.unsafe("set local role authenticated").execute();
    const claims = pipelined(tx)`select set_config('request.jwt.claim.sub', ${userId}, true),
                    set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`.execute();
    const [, , out] = await Promise.all([role, claims, fn(pipelined(tx))]);
    return out;
  };
  return (snapshot
    ? db().begin("isolation level repeatable read, read only", run)
    : db().begin(run)) as Promise<T>;
}

export async function asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return asAuthenticated(userId, fn, false);
}

/** Consistent, read-only snapshot for multi-query reporting. */
export async function asUserSnapshot<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return asAuthenticated(userId, fn, true);
}

/** Fixed-window rate limit backed by public.check_rate_limit (PRD §52). */
export async function rateLimit(bucket: string, max: number, windowSeconds: number): Promise<boolean> {
  return asService(async (tx) => {
    const [row] = await tx<{ ok: boolean }[]>`select public.check_rate_limit(${bucket}, ${max}, ${windowSeconds}) as ok`;
    return row?.ok === true;
  });
}
