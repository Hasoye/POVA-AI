import { isDemoMode } from "@/lib/server/demo";
import { demoSession } from "@/lib/server/demo-routes";
import { auth } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { getProfile } from "@/lib/server/profile";

export async function GET() {
  if (isDemoMode()) return demoSession(); // before auth(), profile lookups, DB or strict env parsing
  const userId = await auth().currentUserId();
  if (!userId) return json({ authenticated: false });
  const profile = await getProfile(userId);
  return json({ authenticated: true, username: profile?.username ?? null });
}
