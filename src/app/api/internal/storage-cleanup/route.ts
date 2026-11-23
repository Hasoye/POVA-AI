import { createHash, timingSafeEqual } from "node:crypto";
import { isDemoMode } from "@/lib/server/demo-flag";
import { serverEnv } from "@/lib/server/env";
import { fail, json } from "@/lib/server/http";
import { cleanupStagingUploads } from "@/lib/server/upload-cleanup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * INTERNAL: scheduled cleanup of staff photo uploads that were never saved (see vercel.json "crons").
 * Vercel Cron calls it with "Authorization: Bearer <CRON_SECRET>". Fails closed: without CRON_SECRET configured, or
 * with any other header (or in demo mode), it answers 404 and does nothing. Logs and returns counts only — never paths or contents.
 */
export async function GET(req: Request) {
  if (isDemoMode()) return fail(404, "not_found"); // demo deployments have no storage or database
  const secret = serverEnv().CRON_SECRET;
  if (!secret) return fail(404, "not_found");
  if (!timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) return fail(404, "not_found");
  const counts = await cleanupStagingUploads();
  console.info(JSON.stringify({ job: "storage-cleanup", counts }));
  return json({ ok: true, counts });
}
