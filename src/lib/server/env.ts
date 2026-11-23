import "server-only";
import { z } from "zod";

/**
 * The ONLY place server secrets are read (enforced by ESLint).
 * Importing this file from client code fails the build via "server-only".
 *
 * Providers:
 *  - supabase / anthropic: production implementations. gemini: development/evaluation only (free tier).
 *  - dev / local: development & test stand-ins. Refused when APP_ENV=production.
 */
const ServerEnv = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]),
    /** Test-only secret for the internal evaluation route. Generated per run by eval:ai; refused in production. */
    EVAL_INTERNAL_TOKEN: z.string().min(32).optional(),
    DATABASE_URL: z.string().min(1),
    SESSION_SECRET: z.string().min(32),
    AUTH_PROVIDER: z.enum(["supabase", "dev"]),
    STORAGE_PROVIDER: z.enum(["supabase", "local"]),
    AI_PROVIDER: z.enum(["anthropic", "gemini", "dev"]),
    NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    AI_PROVIDER_API_KEY: z.string().min(1).optional(),
    AI_MODEL_ID: z.string().min(1).optional(),
    LOCAL_STORAGE_DIR: z.string().default(".data/storage"),
    /**
     * Secret for the scheduled storage cleanup (/api/internal/storage-cleanup). Vercel Cron sends it as
     * "Authorization: Bearer <CRON_SECRET>". Without it the route does nothing (404).
     */
    CRON_SECRET: z.string().min(32).optional(),
    /** Test-only override (local mock Gemini server). Refused in production. */
    GEMINI_API_BASE_URL: z.string().url().optional()
  })
  .superRefine((e, ctx) => {
    if (e.APP_ENV === "production") {
      for (const [k, bad] of [["AUTH_PROVIDER", "dev"], ["STORAGE_PROVIDER", "local"], ["AI_PROVIDER", "dev"]] as const) {
        if (e[k] === bad) ctx.addIssue({ code: "custom", path: [k], message: `${k}=${bad} is not allowed in production` });
      }
    }
    const needsSupabase = e.AUTH_PROVIDER === "supabase" || e.STORAGE_PROVIDER === "supabase";
    if (needsSupabase) {
      for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const) {
        if (!e[k]) ctx.addIssue({ code: "custom", path: [k], message: `${k} is required for Supabase providers` });
      }
    }
    if (e.APP_ENV === "production" && e.EVAL_INTERNAL_TOKEN) {
      ctx.addIssue({ code: "custom", path: ["EVAL_INTERNAL_TOKEN"], message: "The internal evaluation route is test-only and must not be enabled in production" });
    }
    if (e.APP_ENV === "production" && e.GEMINI_API_BASE_URL) {
      ctx.addIssue({ code: "custom", path: ["GEMINI_API_BASE_URL"], message: "GEMINI_API_BASE_URL is a test-only override" });
    }
    // Gemini is configured on a free development tier: never in production, never for real user scans.
    if (e.APP_ENV === "production" && e.AI_PROVIDER === "gemini") {
      ctx.addIssue({ code: "custom", path: ["AI_PROVIDER"], message: "AI_PROVIDER=gemini is for development/evaluation only and is not allowed in production" });
    }
    if (e.AI_PROVIDER === "anthropic" || e.AI_PROVIDER === "gemini") {
      for (const k of ["AI_PROVIDER_API_KEY", "AI_MODEL_ID"] as const) {
        if (!e[k]) ctx.addIssue({ code: "custom", path: [k], message: `${k} is required for the AI provider` });
      }
    }
  });

export type ServerEnv = z.infer<typeof ServerEnv>;

let cached: ServerEnv | undefined;
export function serverEnv(): ServerEnv {
  cached ??= ServerEnv.parse(process.env);
  return cached;
}

export const isProduction = () => serverEnv().APP_ENV === "production";
