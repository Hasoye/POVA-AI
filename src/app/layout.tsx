import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource/ibm-plex-serif/400.css";
import "@fontsource/ibm-plex-serif/500.css";
import "@fontsource/work-sans/400.css";
import "@fontsource/work-sans/500.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "P.O.V.A — check if your product is original",
  description: "Scan a product and see what the available evidence supports.",
  // iOS Safari's data detectors rewrite phone-number / date / address-like text in the server HTML into links BEFORE
  // React hydrates (e.g. scan dates and times on History and results, or packaging text quoted in a difference),
  // so the DOM no longer matches what React rendered. Turning the detectors off keeps the HTML as rendered.
  formatDetection: { telephone: false, date: false, address: false, email: false }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#6d28d9" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-NG">
      <body>{children}</body>
    </html>
  );
}
