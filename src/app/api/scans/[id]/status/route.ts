import { accessFor, fail, json, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { scanStatus } from "@/lib/server/scans";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  try {
    return json(await scanStatus(id, await accessFor(id)));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
