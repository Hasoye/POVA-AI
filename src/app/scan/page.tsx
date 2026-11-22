import type { Metadata } from "next";
import { ScanFlow } from "@/components/scan/ScanFlow";

export const metadata: Metadata = { title: "Scan a product — P.O.V.A" };

export default function ScanPage() {
  return <ScanFlow />;
}
