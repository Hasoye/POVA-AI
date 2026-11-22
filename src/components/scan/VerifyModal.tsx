"use client";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, errorText } from "./api";
import { BackIcon, BigCheckIcon } from "../Icons";
import styles from "./Modal.module.css";

type Channel = "phone" | "email";
type Step = "details" | "code" | "username" | "verified";
const RESEND_SECONDS = 30;

/**
 * Result-gated verification (PRD §5–§6). Visuals: Figma 129:614 (form card), 134:734 / 137:908 (code),
 * 137:1085 (verified). PRD changes: "Verify to see your result", phone OR email + username on one page,
 * no password, no Google sign-in, no separate login screen.
 */
export function VerifyModal({ onRevealed }: { onRevealed: (scanId: string | null) => void }) {
  const [step, setStep] = useState<Step>("details");
  const [channel, setChannel] = useState<Channel>("phone");
  const [value, setValue] = useState("");
  const [username, setUsername] = useState("");
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const [scanId, setScanId] = useState<string | null>(null);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  // PRD §6: reveal immediately after verification; the Figma "verified" card shows briefly.
  useEffect(() => {
    if (step !== "verified") return;
    const t = setTimeout(() => onRevealed(scanId), 900);
    return () => clearTimeout(t);
  }, [step, scanId, onRevealed]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.sendOtp(channel, value, username);
      setStep("code");
      setDigits(Array(6).fill(""));
      setCodeError(false);
      setResendIn(RESEND_SECONDS);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(code: string) {
    setError(null);
    setBusy(true);
    try {
      const r = await api.verifyOtp(channel, value, username, code);
      setScanId(r.scanId);
      if (r.needsUsername) {
        setError(r.usernameError === "username_taken" ? "That username is taken. Choose another." : "Choose a different username.");
        setStep("username");
      } else setStep("verified");
    } catch (err) {
      const invalid = err instanceof ApiError && (err.code === "invalid_code" || err.code === "expired");
      setCodeError(invalid);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveUsername(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.setUsername(username);
      setStep("verified");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function setDigit(i: number, raw: string) {
    const clean = raw.replace(/\D/g, "");
    setCodeError(false);
    setDigits((prev) => {
      const next = [...prev];
      if (clean.length > 1) clean.slice(0, 6 - i).split("").forEach((d, k) => (next[i + k] = d));
      else next[i] = clean.slice(-1);
      return next;
    });
    // Move focus synchronously so fast typing never lands in the previous box.
    if (clean) boxes.current[Math.min(5, i + Math.max(1, clean.length))]?.focus();
  }

  // Submit once all six digits are present (works for typing, paste and SMS autofill).
  const code = digits.join("");
  const submitted = useRef<string | null>(null);
  useEffect(() => {
    if (code.length < 6) submitted.current = null; // editing re-arms auto-submit, even for the same code
    if (step !== "code" || code.length !== 6 || busy || submitted.current === code) return;
    submitted.current = code;
    void verify(code);
  }, [code, step]); // verify/busy intentionally omitted: submit once per completed code

  const noun = channel === "phone" ? "phone" : "email";

  return (
    <div className={`${styles.overlay} ${styles.sheet}`} role="dialog" aria-modal="true" aria-labelledby="verify-title" data-testid="verify-modal">
      <div className={styles.card}>
        <span className={styles.handle} aria-hidden />
        {step === "details" && (
          <form onSubmit={send} style={{ display: "contents" }} noValidate>
            <div>
              <h2 id="verify-title" className={styles.title}>Verify to see your result</h2>
              <p className={styles.sub} style={{ marginTop: 6 }}>Your result is ready. We&rsquo;ll send you a 6-digit code — no password needed.</p>
            </div>
            <div className={styles.toggle} role="tablist" aria-label="Verify with">
              {(["phone", "email"] as const).map((c) => (
                <button key={c} type="button" role="tab" aria-selected={channel === c} data-testid={`channel-${c}`}
                  className={`${styles.toggleBtn} ${channel === c ? styles.toggleOn : ""}`}
                  onClick={() => { setChannel(c); setValue(""); setError(null); }}>
                  {c === "phone" ? "Phone" : "Email"}
                </button>
              ))}
            </div>
            <label className={styles.field}>
              <span className={styles.label}>{channel === "phone" ? "Phone number" : "Email address"}</span>
              <input className={styles.input} value={value} onChange={(e) => setValue(e.target.value)} required data-testid="contact-input"
                type={channel === "phone" ? "tel" : "email"} inputMode={channel === "phone" ? "tel" : "email"}
                autoComplete={channel === "phone" ? "tel" : "email"} placeholder={channel === "phone" ? "0803 123 4567" : "Enter email address"} />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Username</span>
              <input className={styles.input} value={username} onChange={(e) => setUsername(e.target.value.trim())} required data-testid="username-input"
                autoComplete="username" placeholder="Choose a username" maxLength={30} />
              <span className={styles.hint}>This is how you&rsquo;ll appear in P.O.V.A. Your {noun} stays private.</span>
            </label>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <button className={styles.primary} type="submit" disabled={busy || !value || !username} data-testid="continue">
              {busy ? "Sending code…" : "Continue"} <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} />
            </button>
          </form>
        )}

        {step === "code" && (
          <>
            <button className={styles.back} onClick={() => { setStep("details"); setError(null); }} aria-label={`Change ${noun}`}><BackIcon /></button>
            <div>
              <h2 id="verify-title" className={styles.title}>Verify your {noun}</h2>
              <p className={styles.sub} style={{ marginTop: 6 }}>Enter the 6-digit code we sent to {value}.</p>
            </div>
            <div className={styles.otp} role="group" aria-label="Verification code">
              {digits.map((d, i) => (
                <input key={i} ref={(el) => { boxes.current[i] = el; }} className={`${styles.otpBox} ${codeError ? styles.otpError : ""}`}
                  value={d} autoFocus={i === 0} inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"} maxLength={6} aria-label={`Digit ${i + 1}`}
                  data-testid={`otp-${i}`}
                  onChange={(e) => setDigit(i, e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Backspace" && !d && i > 0) boxes.current[i - 1]?.focus(); }} />
              ))}
            </div>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <p className={styles.resend}>
              Didn&rsquo;t receive the code? {resendIn > 0 ? <>Click to resend in {resendIn}s. </> : null}
              <button onClick={() => send()} disabled={resendIn > 0 || busy}>Resend code</button>
            </p>
            <button className={styles.primary} onClick={() => verify(digits.join(""))} disabled={busy || digits.some((x) => !x)} data-testid="verify-code">
              {busy ? "Verifying…" : "Verify"} <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} />
            </button>
          </>
        )}

        {step === "username" && (
          <form onSubmit={saveUsername} style={{ display: "contents" }}>
            <h2 id="verify-title" className={styles.title}>Choose a username</h2>
            <label className={styles.field}>
              <span className={styles.label}>Username</span>
              <input className={`${styles.input} ${styles.inputError}`} value={username} onChange={(e) => setUsername(e.target.value.trim())} maxLength={30} data-testid="username-retry" />
            </label>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <button className={styles.primary} type="submit" disabled={busy}>Continue <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} /></button>
          </form>
        )}

        {step === "verified" && (
          <>
            <div className={styles.center}><BigCheckIcon /></div>
            <div>
              <h2 id="verify-title" className={styles.title}>{channel === "phone" ? "Phone" : "Email"} verified!</h2>
              <p className={styles.sub} style={{ marginTop: 6 }}>You&rsquo;re all set. Your scan has been saved to your account.</p>
            </div>
            <button className={styles.primary} onClick={() => onRevealed(scanId)} data-testid="reveal-result">
              Reveal result <img src="/figma/arrow-right-white.svg" alt="" width={20} height={20} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
