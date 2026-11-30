// Production-mode HTTPS for testing on a phone (development machines only). TLS verification is never disabled.
//
// Why: `next dev` adds things a production build doesn't have — React Strict Mode double effects, the HMR websocket
// (whose failed reconnects or session changes make the dev client reload the page), on-demand compilation. To tell
// whether a phone problem is the app or the dev tooling, run the SAME code as a production build behind HTTPS
// (Safari needs a secure origin for the camera):
//
//   npm run build
//   npm run start                                   # http://localhost:3000 (production build, no HMR, no Strict Mode)
//   $env:POVA_HTTPS_CERT = "C:\certs\192.168.18.5+1.pem"       # your mkcert certificate (kept OUTSIDE the repo)
//   $env:POVA_HTTPS_KEY  = "C:\certs\192.168.18.5+1-key.pem"
//   npm run https:proxy                             # https://<LAN-IP>:3443 → http://127.0.0.1:3000
//
// The Host header is passed through unchanged, so the app's same-origin checks see the address the phone used.
// Nothing is logged except method, path (without the query string), status and duration.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { URL } from "node:url";

const cert = process.env.POVA_HTTPS_CERT;
const key = process.env.POVA_HTTPS_KEY;
const port = Number(process.env.POVA_HTTPS_PORT ?? 3443);
const upstream = new URL(process.env.POVA_UPSTREAM ?? "http://127.0.0.1:3000");
const repo = realpathSync(path.join(import.meta.dirname, ".."));

function fatal(msg) { console.error(`✗ ${msg}`); process.exit(1); }
if (!cert || !key) fatal("Set POVA_HTTPS_CERT and POVA_HTTPS_KEY to your certificate and key files (outside the repository).");
for (const f of [cert, key]) {
  if (!existsSync(f)) fatal(`File not found: ${f}`);
  const norm = (x) => (process.platform === "win32" ? x.toLowerCase() : x); // Windows paths are case-insensitive
  if (norm(realpathSync(f)).startsWith(norm(repo + path.sep))) fatal(`Keep certificates outside the repository: ${f}`);
}
if (upstream.protocol !== "http:" || !["127.0.0.1", "localhost", "::1"].includes(upstream.hostname)) fatal("POVA_UPSTREAM must be a local http:// address.");

const server = https.createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  const started = Date.now();
  const p = http.request({ hostname: upstream.hostname, port: upstream.port || 80, method: req.method, path: req.url,
    headers: { ...req.headers, "x-forwarded-proto": "https" } }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
    r.on("end", () => console.log(`${req.method} ${(req.url ?? "").split("?")[0]} ${r.statusCode} ${Date.now() - started}ms`));
  });
  p.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end("Upstream not reachable — is `npm run start` running?"); });
  req.pipe(p);
});
server.listen(port, "0.0.0.0", () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address);
  console.log(`HTTPS proxy → ${upstream.origin}`);
  for (const a of lan) console.log(`  open on the phone: https://${a}:${port}/scan   (add ?scan-debug=1 for the diagnostics overlay)`);
});
