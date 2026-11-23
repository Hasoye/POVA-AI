// Safety checks for scripts/reset-local.ts (LOCAL development only). Pure: no I/O besides path resolution.
import path from "node:path";

/** Local storage buckets the app writes to. Only these folders are ever cleared — nothing else in the storage dir. */
export const LOCAL_BUCKETS = ["scan-images", "reference-assets", "reference-provenance", "counterfeit-assets", "report-images", "request-images"] as const;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export interface ResetPlan { databaseUrl: string; database: string; host: string; storageDir: string; bucketDirs: string[] }
export type ResetCheck = { ok: true; plan: ResetPlan } | { ok: false; problems: string[] };

/**
 * Refuses anything that could touch production or a remote system. All of these must hold:
 *  - APP_ENV is not "production"; STORAGE_PROVIDER is "local" (remote storage is never touched); AUTH_PROVIDER is "dev"
 *  - DATABASE_URL points at this machine (localhost / 127.0.0.1 / ::1) and the database name starts with "pova"
 *  - the storage directory resolves to a sub-folder inside the project (never the project root, never outside it)
 */
export function checkLocalReset(env: Record<string, string | undefined>, cwd: string, dbNameArg?: string): ResetCheck {
  const problems: string[] = [];
  if (env.APP_ENV === "production") problems.push("APP_ENV is production.");
  if (env.STORAGE_PROVIDER !== "local") problems.push(`STORAGE_PROVIDER must be "local" (is "${env.STORAGE_PROVIDER ?? "unset"}").`);
  if (env.AUTH_PROVIDER !== "dev") problems.push(`AUTH_PROVIDER must be "dev" (is "${env.AUTH_PROVIDER ?? "unset"}").`);

  const raw = env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/pova_dev";
  let url: URL | null = null;
  try { url = new URL(raw); } catch { problems.push("DATABASE_URL is not a valid URL."); }
  const host = url?.hostname ?? "";
  if (url && !LOCAL_HOSTS.has(host)) problems.push(`DATABASE_URL host "${host}" is not this machine.`);
  const database = dbNameArg ?? (url?.pathname.slice(1) || "pova_dev");
  if (!/^pova[a-z0-9_]*$/.test(database)) problems.push(`Database name "${database}" must start with "pova" (lowercase letters, digits, _).`);

  const root = path.resolve(cwd);
  const storageDir = path.resolve(root, env.LOCAL_STORAGE_DIR ?? ".data/storage");
  const rel = path.relative(root, storageDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) problems.push("LOCAL_STORAGE_DIR must be a folder inside the project.");

  if (problems.length) return { ok: false, problems };
  return { ok: true, plan: { databaseUrl: raw, database, host, storageDir, bucketDirs: LOCAL_BUCKETS.map((b) => path.join(storageDir, b)) } };
}
