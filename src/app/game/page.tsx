import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { Nav } from "@/components/Nav";
import { SpotTheOriginalGame } from "@/components/game/SpotTheOriginalGame";

export const metadata: Metadata = { title: "Spot the original — P.O.V.A" };

/** Spot the Original: open to everyone, client-only, isolated from real verification. */
export default function GamePage() {
  return (
    <>
      <Nav />
      <SpotTheOriginalGame />
      <Footer />
    </>
  );
}
