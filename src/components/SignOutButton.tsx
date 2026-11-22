"use client";
import { useRouter } from "next/navigation";

/** Sign out. Lives in the site navigation (desktop links and mobile menu), styled by the caller. */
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
