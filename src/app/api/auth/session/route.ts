import { auth } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { getProfile } from "@/lib/server/profile";

export async function GET() {
  const userId = await auth().currentUserId();
  if (!userId) return json({ authenticated: false });
  const profile = await getProfile(userId);
  return json({ authenticated: true, username: profile?.username ?? null });
}
