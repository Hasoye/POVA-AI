import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json } from "@/lib/server/http";

export async function POST() {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  await auth().signOut();
  return json({ ok: true });
}
