"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import m from "@/components/scan/Modal.module.css";

export function LoginForm() {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(url: string, body: unknown) {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, status: res.status };
  }
  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await post("/api/admin/login/send", { email });
    setBusy(false);
    if (r.ok) setStep("code"); else setError(r.status === 429 ? "Too many attempts. Try again later." : "Enter a valid email address.");
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    const r = await post("/api/admin/login/verify", { email, code });
    setBusy(false);
    if (r.ok) { router.push("/admin"); router.refresh(); } else setError(r.status === 429 ? "Too many attempts. Try again later." : "Incorrect code. Please try again");
  }
  return (
    <div className={m.card} data-testid="admin-login">
      <h1 className={m.title}>Staff sign in</h1>
      {step === "email" ? (
        <form onSubmit={send} style={{ display: "contents" }}>
          <p className={m.sub}>For P.O.V.A staff only. We&rsquo;ll send a 6-digit code to your staff email.</p>
          <label className={m.field}><span className={m.label}>Staff email</span>
            <input className={m.input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" data-testid="admin-email" /></label>
          {error && <p className={m.error} role="alert">{error}</p>}
          <button className={m.primary} disabled={busy || !email} data-testid="admin-send">{busy ? "Sending…" : "Send code"}</button>
        </form>
      ) : (
        <form onSubmit={verify} style={{ display: "contents" }}>
          <p className={m.sub}>If {email} is a staff account, a code has been sent.</p>
          <label className={m.field}><span className={m.label}>6-digit code</span>
            <input className={m.input} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} data-testid="admin-code" /></label>
          {error && <p className={m.error} role="alert">{error}</p>}
          <button className={m.primary} disabled={busy || code.length !== 6} data-testid="admin-verify">{busy ? "Verifying…" : "Sign in"}</button>
        </form>
      )}
    </div>
  );
}
