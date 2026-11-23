"use client";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import styles from "./admin.module.css";

/**
 * Form for admin flows with photos (Add product, references, updated versions, counterfeit evidence).
 * Photos use PhotoSlot: each is uploaded on its own when chosen, and the form submits only small signed grants — no
 * image ever travels inside the Server Action. On submit this waits for slots still uploading, and stops with a clear
 * message if a required photo is missing or a photo failed (that slot can be retried on its own).
 * Validation and processing always remain on the server.
 */
export function UploadForm({ action, children, className, testId }: { action: (fd: FormData) => Promise<void>; children: ReactNode; className?: string; testId?: string }) {
  const ready = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    if (ready.current) { ready.current = false; return; }
    e.preventDefault();
    const form = e.currentTarget;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
    setProblem(null);
    setWaiting(true);
    try {
      const slots = () => Array.from(form.querySelectorAll<HTMLElement>("[data-upload-slot]"));
      for (let waited = 0; slots().some((el) => el.dataset.state === "uploading") && waited < 180_000; waited += 250) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      const blocked = slots().find((el) => el.dataset.state === "uploading" || el.dataset.state === "failed" || (el.dataset.required !== undefined && el.dataset.state !== "done"));
      if (blocked) {
        const name = blocked.dataset.label ?? "A photo";
        setProblem(blocked.dataset.state === "failed" ? `${name}: the upload failed — retry it or choose another photo.`
          : blocked.dataset.state === "uploading" ? `${name} is still uploading.` : `Upload the ${name} photo.`);
        blocked.querySelector<HTMLInputElement>('input[type="file"]')?.focus();
        return;
      }
    } finally {
      setWaiting(false);
    }
    // Resubmit on a fresh task: while the original submit event is still being dispatched, the browser silently
    // ignores requestSubmit().
    await new Promise((resolve) => setTimeout(resolve, 0));
    ready.current = true;
    form.requestSubmit(submitter ?? undefined);
  }

  return (
    <form action={action} onSubmit={onSubmit} onChange={() => setProblem(null)} className={className} data-testid={testId} data-waiting={waiting || undefined}>
      {children}
      {problem && <p className={styles.err} role="alert" data-testid="upload-problem">{problem}</p>}
    </form>
  );
}

/** Submit button that shows progress while photos finish uploading and the form is saved. */
export function SubmitButton({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} disabled={pending} aria-busy={pending} data-testid={testId}>
      {pending ? "Saving…" : children}
    </button>
  );
}
