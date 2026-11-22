// Cross-platform Postgres helpers for local development/evaluation (no psql required).
import { readFileSync } from "node:fs";
import postgres from "postgres";

export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** Drops and recreates a LOCAL database. Refuses anything that isn't localhost. */
export async function recreateDatabase(baseUrl: string, name: string): Promise<string> {
  const host = new URL(baseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to recreate a database on non-local host ${host}`);
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("invalid database name");
  const admin = postgres(withDatabase(baseUrl, "postgres"), { onnotice: () => undefined, max: 1 });
  try {
    await admin.unsafe(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name}' and pid <> pg_backend_pid()`);
    await admin.unsafe(`drop database if exists ${name}`);
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.end();
  }
  return withDatabase(baseUrl, name);
}

export async function applySqlFiles(url: string, files: string[]): Promise<void> {
  const sql = postgres(url, { onnotice: () => undefined, max: 1 });
  try {
    for (const f of files) await sql.unsafe(readFileSync(f, "utf8"));
  } finally {
    await sql.end();
  }
}
