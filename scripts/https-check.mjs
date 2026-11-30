// Local HTTPS trust diagnostics (development only). Verification stays ON — this never disables or bypasses TLS checks.
//
//   npm run https:check                       # checks https://localhost:3000
//   npm run https:check -- https://192.168.1.20:3000
//
// Why it matters: when a Next.js server action redirects (e.g. the admin sign-in), the dev server fetches the target from
// its OWN https origin. Node.js does not read the Windows certificate store, so unless it is told about the mkcert root
// CA it logs "failed to get redirect response … UNABLE_TO_VERIFY_LEAF_SIGNATURE" (the browser then does a normal
// redirect, so it is a warning, not a failure).
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";

const target = process.argv[2] ?? "https://localhost:3000";
const say = (ok, msg) => console.log(`${ok === null ? "  ·" : ok ? "  ✓" : "  ✗"} ${msg}`);
console.log(`Local HTTPS check — Node ${process.version} on ${process.platform}\n`);

const extra = process.env.NODE_EXTRA_CA_CERTS;
const defaultRoot = process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "mkcert", "rootCA.pem")
  : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "mkcert", "rootCA.pem")
  : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "mkcert", "rootCA.pem");
say(null, `mkcert's default root CA location: ${defaultRoot} ${existsSync(defaultRoot) ? "(found)" : "(not found)"}`);

if (!extra) {
  say(false, "NODE_EXTRA_CA_CERTS is not set in THIS terminal.");
} else if (!existsSync(extra)) {
  say(false, `NODE_EXTRA_CA_CERTS points to a file that doesn't exist: ${extra}`);
  say(null, "(Node then prints “Warning: Ignoring extra certs from …” at startup and keeps the warning.)");
} else {
  try {
    const cert = new X509Certificate(readFileSync(extra));
    say(cert.ca, cert.ca ? `NODE_EXTRA_CA_CERTS is a CA certificate: ${cert.subject.replace(/\n/g, ", ")}` : `NODE_EXTRA_CA_CERTS is NOT a CA certificate (looks like a server/leaf certificate): ${cert.subject.replace(/\n/g, ", ")} — point it at rootCA.pem instead.`);
    say(null, `valid until ${cert.validTo}`);
  } catch {
    say(false, `NODE_EXTRA_CA_CERTS isn't a readable PEM certificate: ${extra}`);
  }
}
if ((process.env.NODE_OPTIONS ?? "").includes("--use-system-ca")) say(null, "NODE_OPTIONS includes --use-system-ca (Node reads the OS store).");

await new Promise((resolve) => {
  const req = https.get(target, { timeout: 5000 }, (res) => {
    say(true, `${target} answered over verified TLS (HTTP ${res.statusCode}). Server-side redirects will work.`);
    res.resume();
    resolve();
  });
  req.on("timeout", () => req.destroy(new Error("timeout")));
  req.on("error", (e) => {
    const code = e.code ?? e.message;
    say(false, `${target}: ${code}`);
    if (code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || code === "SELF_SIGNED_CERT_IN_CHAIN" || code === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY") {
      say(null, "Node doesn't trust the CA that signed the dev certificate. Set NODE_EXTRA_CA_CERTS to mkcert's rootCA.pem in the SAME terminal, BEFORE starting the server (a value in .env.local is read too late).");
    } else if (code === "ERR_TLS_CERT_ALTNAME_INVALID") {
      say(null, "The certificate doesn't cover this host name / IP. Generate one that includes it (mkcert localhost 127.0.0.1 <your LAN IP>).");
    } else if (code === "ECONNREFUSED" || code === "timeout") {
      say(null, "Nothing answered — start the dev server first (npm run dev -- --experimental-https).");
    }
    resolve();
  });
});
console.log(`\nWindows (PowerShell), before starting the dev server in the same window:
  $env:NODE_EXTRA_CA_CERTS = "$env:LOCALAPPDATA\\mkcert\\rootCA.pem"     # or: Join-Path (mkcert -CAROOT) "rootCA.pem"
  Test-Path $env:NODE_EXTRA_CA_CERTS                                  # must print True
  npm run dev -- --experimental-https
Never use NODE_TLS_REJECT_UNAUTHORIZED=0.`);
