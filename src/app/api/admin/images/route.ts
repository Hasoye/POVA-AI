import { requireStaffApi } from "@/lib/server/admin-api";
import { fail } from "@/lib/server/http";
import { asUser } from "@/lib/server/db";
import { storage, type Bucket } from "@/lib/server/storage";

const TABLE: Record<Bucket, string> = {
  "scan-images": "scan_images",
  "reference-assets": "reference_assets",
  "reference-provenance": "reference_provenance_assets",
  "counterfeit-assets": "counterfeit_pattern_assets",
  "report-images": "user_report_images",
  "request-images": "product_verification_request_images"
};

/** Staff-only private image access. The path must exist in the bucket's table, read under the staff user's RLS. */
export async function GET(req: Request) {
  const staff = await requireStaffApi();
  if (!staff) return fail(401, "unauthorized");
  const url = new URL(req.url);
  const bucket = url.searchParams.get("bucket") as Bucket | null;
  const path = url.searchParams.get("path") ?? "";
  if (!bucket || !(bucket in TABLE)) return fail(400, "bad_bucket");
  const table = TABLE[bucket];
  const found = await asUser(staff.userId, async (tx) => (await tx`select 1 from ${tx(table)} where storage_path = ${path}`).length > 0);
  if (!found) return fail(404, "not_found");
  const bytes = await storage().get(bucket, path);
  if (!bytes) return fail(404, "not_found");
  return new Response(Buffer.from(bytes), { headers: { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
