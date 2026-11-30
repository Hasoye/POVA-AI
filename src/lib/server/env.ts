import "server-only";
import { z } from "zod";

/**
 * The ONLY place server secrets are read (enforced by ESLint).
 * Importing this file from client code fails the build via "server-only".
 *
 * Providers:
 *  - supabase / anthropic / gemini: production implementations (gemini: the MVP vision provider; development model
 *    gemini-3.5-flash-lite — set by AI_MODEL_ID, never hard-coded).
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
    GEMINI_API_BASE_URL: z.string().url().optional(),
    /**
     * AI request budgets (every outbound generation attempt counts: failures, retries, camera, manual, gallery, final
     * verification). Defaults are conservative DEVELOPMENT values, not launch limits. See ai-guard.ts.
     */
    AI_BUDGET_PER_SCAN: z.coerce.number().int().min(1).max(1000).default(10),
    AI_BUDGET_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(10),
    AI_BUDGET_PER_DAY: z.coerce.number().int().min(1).max(10_000_000).default(50),
    /** Further attempts after a transient failure (5xx / network / timeout / malformed answer). Never for 4xx. */
    AI_MAX_RETRIES: z.coerce.number().int().min(0).max(2).default(1),
    /** AI-assisted admin registration (reading reference photos): requests per UTC day, within the global budgets. */
    AI_BUDGET_ADMIN_PER_DAY: z.coerce.number().int().min(0).max(100_000).default(30),
    /** Longest edge of photos sent to the model (px). Lower = faster/cheaper but small print may suffer; measure first. */
    AI_IMAGE_MAX_EDGE: z.coerce.number().int().min(768).max(2048).default(1568),
    /** Test-only: the dev AI stand-in fails every call with this provider status (e.g. 404, 429, 503). Refused in production. */
    DEV_AI_FAIL: z.string().regex(/^[45]\d\d$/).optional()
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
    if (e.APP_ENV === "production" && e.DEV_AI_FAIL) {
      ctx.addIssue({ code: "custom", path: ["DEV_AI_FAIL"], message: "DEV_AI_FAIL is a test-only switch" });
    }
    // A Gemini model CODE (e.g. gemini-3.5-flash-lite), not a display name ("Gemini 3.5 Flash Lite"). Caught here
    // instead of as a 404 on every photo. A leading "models/" is accepted (the API's own naming).
    if (e.AI_PROVIDER === "gemini" && e.AI_MODEL_ID && !/^(models\/)?[a-z0-9][a-z0-9.-]{0,79}$/.test(e.AI_MODEL_ID.trim())) {
      ctx.addIssue({ code: "custom", path: ["AI_MODEL_ID"], message: "AI_MODEL_ID must be a Gemini model code such as gemini-3.5-flash-lite" });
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
