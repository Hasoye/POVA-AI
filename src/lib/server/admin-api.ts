import "server-only";
import { currentStaff, type Staff } from "./admin";

/** API-route variant of requireStaff (returns null instead of redirecting). */
export async function requireStaffApi(): Promise<Staff | null> {
  return currentStaff();
}
