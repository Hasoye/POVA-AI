// Application-tracked AI usage from the database (durable counters; works without the server running).
// The provider's authoritative quota/billing is only in Google AI Studio. Never prints keys.
// Usage: npm run ai:usage            (reads DATABASE_URL and AI_* limits from the environment / .env.local)
import postgres from "postgres";
import { loadEnvFile } from "./lib/envfile.ts";

const env = loadEnvFile(".env.local");
const url = env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/pova_dev";
const limits = { perScan: Number(env.AI_BUDGET_PER_SCAN ?? 10), perMinute: Number(env.AI_BUDGET_PER_MINUTE ?? 10), perDay: Number(env.AI_BUDGET_PER_DAY ?? 50) };
const sql = postgres(url, { onnotice: () => undefined, max: 1 });
try {
  const [u] = await sql<{ minute: number; day: number; scans: number; busiest: number | null }[]>`
    select
      coalesce((select sum(hits) from public.rate_limits where bucket = 'ai:gen' and window_start > now() - interval '60 seconds'), 0)::int as minute,
      coalesce((select sum(hits) from public.rate_limits where bucket = 'ai:gen' and window_start >= date_trunc('day', now(), 'UTC')), 0)::int as day,
      (select count(*)::int from public.rate_limits where bucket like 'ai:scan:%') as scans,
      (select max(hits)::int from public.rate_limits where bucket like 'ai:scan:%') as busiest`;
  console.log(`AI provider: ${env.AI_PROVIDER ?? "(unset)"} · model: ${env.AI_MODEL_ID ?? "(unset)"}`);
  console.log(`Generation requests today (UTC): ${u?.day ?? 0} / ${limits.perDay}   · last 60 s: ${u?.minute ?? 0} / ${limits.perMinute}`);
  console.log(`Scans that used AI: ${u?.scans ?? 0} · most requests in one scan: ${u?.busiest ?? 0} / ${limits.perScan}`);
  console.log("Application-tracked only — the provider's own quota is in Google AI Studio. Details while the app runs: /admin (AI service) or /api/admin/ai-usage.");
} finally {
  await sql.end();
}
