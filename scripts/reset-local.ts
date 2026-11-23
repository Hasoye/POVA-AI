// LOCAL DEVELOPMENT ONLY: return the local database + local photo storage to the default seeded state.
//
//   npm run db:reset-local            → checks everything and prints what WOULD happen (changes nothing)
//   npm run db:reset-local -- --yes   → does it
//
// What it does (only after every safety check passes):
//   1. deletes the app's photo folders inside LOCAL_STORAGE_DIR (scan, reference, proof-of-purchase, counterfeit,
//      report and request images — including unsaved staging/ uploads); nothing else in that folder is touched
//   2. runs the existing `npm run db:dev` rebuild: drops and recreates the LOCAL database and applies every migration,
//      the two staff accounts (dev-admin@pova.test / dev-reviewer@pova.test) and the verification rules — and nothing
//      else: no products, references, scans, requests or intelligence (a clean, brand-new installation)
//   3. clears the Activity Log rows that step 2 wrote by itself (settings, staff roles, rules), so the Activity Log
//      starts empty too. Audit protection is unchanged; see scripts/lib/bootstrap-audit.ts for its own guards.
// It refuses to run against production, remote databases, Supabase storage or a storage folder outside the project.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { loadEnvFile } from "./lib/envfile.ts";
import { clearBootstrapAudit } from "./lib/bootstrap-audit.ts";
import { checkLocalReset } from "./lib/local-reset.ts";
import { withDatabase } from "./lib/pg.ts";

const args = process.argv.slice(2);
const confirmed = args.includes("--yes");
const env = loadEnvFile(".env.local");
const check = checkLocalReset(env, process.cwd(), args.find((a) => !a.startsWith("--")));
if (!check.ok) {
  console.error(`Refusing to reset:\n - ${check.problems.join("\n - ")}`);
  process.exit(1);
}
const { plan } = check;

// The storage folder must really live inside the project (no symlink escaping it).
const root = realpathSync(process.cwd());
if (existsSync(plan.storageDir)) {
  const real = realpathSync(plan.storageDir);
  if (lstatSync(plan.storageDir).isSymbolicLink() || !real.startsWith(root + path.sep)) {
    console.error("Refusing to reset: LOCAL_STORAGE_DIR resolves outside the project.");
    process.exit(1);
  }
}

console.log(`Local reset plan (database on ${plan.host}):`);
console.log(` - recreate database "${plan.database}": migrations + staff accounts + rules only (no products or other data)`);
console.log(" - start with an empty Activity Log (clears only the rows the rebuild itself writes)");
for (const d of plan.bucketDirs) console.log(` - delete ${path.relative(process.cwd(), d)}${existsSync(d) ? "" : " (not present)"}`);
if (!confirmed) {
  console.log("\nNothing changed. Re-run with --yes to reset:  npm run db:reset-local -- --yes");
  process.exit(0);
}

for (const d of plan.bucketDirs) rmSync(d, { recursive: true, force: true });
execFileSync(process.execPath, ["scripts/dev-db.ts", plan.database, path.relative(process.cwd(), plan.storageDir)], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: plan.databaseUrl }
});
await clearBootstrapAudit(withDatabase(plan.databaseUrl, plan.database), env.APP_ENV ?? process.env.APP_ENV);
console.log("Local reset complete.");
