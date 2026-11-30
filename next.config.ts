import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), geolocation=(), microphone=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }
];

const config: NextConfig = {
  allowedDevOrigins: ["192.168.18.3", "192.168.18.4", "192.168.18.5", "172.20.10.2", "127.0.0.1"],
  poweredByHeader: false,
  // Hide the Next.js development-mode indicator (black circular "N" button, bottom-left, `next dev` only).
  // Production builds never render it; this keeps local review screens identical to production.
  devIndicators: false,
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  }
};
export default config;
