import "server-only";

/** Small JSON bodies only (a round token or id, a choice, a list of seen question ids). Null when unusable. */
export async function readGameBody(req: Request): Promise<Record<string, unknown> | null> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return null;
  const text = await req.text().catch(() => "");
  if (text.length > 8_000) return null;
  try {
    const v: unknown = text ? JSON.parse(text) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
