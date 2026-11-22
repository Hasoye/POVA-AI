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

export async function asService<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db().begin(async (tx) => {
    await tx.unsafe("set local role service_role");
    return fn(tx);
  }) as Promise<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error("invalid user id");
  return db().begin(async (tx) => {
    await tx.unsafe("set local role authenticated");
    await tx`select set_config('request.jwt.claim.sub', ${userId}, true),
                    set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

/** Fixed-window rate limit backed by public.check_rate_limit (PRD §52). */
export async function rateLimit(bucket: string, max: number, windowSeconds: number): Promise<boolean> {
  return asService(async (tx) => {
    const [row] = await tx<{ ok: boolean }[]>`select public.check_rate_limit(${bucket}, ${max}, ${windowSeconds}) as ok`;
    return row?.ok === true;
  });
}
