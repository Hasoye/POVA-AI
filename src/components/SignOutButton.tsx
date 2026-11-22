"use client";
import { useRouter } from "next/navigation";

/** Sign out button (not shown in the persistent navigation; kept for future account flows). The API is POST /api/auth/signout. */
export function SignOutButton({ className, onDone }: { className?: string; onDone?: () => void }) {
  const router = useRouter();
  return (
    <button type="button" className={className} data-testid="sign-out" onClick={async () => {
      await fetch("/api/auth/signout", { method: "POST" });
      onDone?.();
      router.push("/");
      router.refresh();
    }}>Sign out</button>
  );
}
