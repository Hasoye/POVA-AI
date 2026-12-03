import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Footer } from "@/components/Footer";
import { Nav } from "@/components/Nav";
import { SpotTheOriginalGame } from "@/components/game/SpotTheOriginalGame";
import { isGameEnabled } from "@/lib/server/game-flag";

export const metadata: Metadata = { title: "Spot the original — P.O.V.A" };
// The availability switch is read on every request (never baked into a static page).
export const dynamic = "force-dynamic";

/**
 * Spot the Original: isolated from real verification. Coming soon (Phase 39): unless the server is configured with
 * GAME_ENABLED=true, a direct visit is redirected to the homepage before anything renders — the game component,
 * its music, rounds, scoring and leaderboard are never sent or started.
 */
export default function GamePage() {
  if (!isGameEnabled()) redirect("/");
  return (
    <>
      <Nav />
      <SpotTheOriginalGame />
      <Footer />
    </>
  );
}
