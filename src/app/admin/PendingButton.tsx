"use client";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useFormStatus } from "react-dom";

/**
 * Submit button for admin Server Action forms (Phase 33): reacts at once — busy state and a short progress label
 * from the moment it is pressed — and can't be pressed again (or re-submitted with Enter) until the action has
 * finished, including the page update it redirects to. Nothing is claimed as done here: the result is still the
 * server's own success or error message after it finishes.
 */
export function PendingButton({ children, pendingLabel, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { children: ReactNode; pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button {...rest} type="submit" disabled={pending || rest.disabled} aria-busy={pending || undefined} data-pending={pending || undefined}>
      {pending ? (pendingLabel ?? "Working…") : children}
    </button>
  );
}
