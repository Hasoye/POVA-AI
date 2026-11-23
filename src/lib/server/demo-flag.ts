import "server-only";

/**
 * DEMO MODE switch — explicit only (DEMO_MODE=true). Staging/demonstration deployments only.
 *
 * Deliberately does NOT touch serverEnv(): demo requests branch here before any strict environment parsing,
 * database, auth, storage or AI code runs. With DEMO_MODE unset or anything other than "true", nothing changes
 * and the real backend's strict validation applies exactly as before. There is no silent fallback to demo mode.
 * (DEMO_MODE is not a secret, so reading it outside env.ts is allowed.) Kept free of request APIs so routes that
 * only need the switch (e.g. the scheduled storage cleanup) don't load next/headers.
 */
export function isDemoMode(): boolean {
  return process.env.DEMO_MODE === "true";
}
