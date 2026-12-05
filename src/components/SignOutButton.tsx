"use client";
import { useRouter } from "next/navigation";
import { clearAllRequestDrafts } from "@/lib/request-draft";

/** Sign out button (not shown in the persistent navigation; kept for future account flows). The API is POST /api/auth/signout. */
export function SignOutButton({ className, onDone }: { className?: string; onDone?: () => void }) {
  const router = useRouter();
  return (
    <button type="button" className={className} data-testid="sign-out" onClick={async () => {
      clearAllRequestDrafts(); // no product-request draft survives sign-out in this tab
      await fetch("/api/auth/signout", { method: "POST" });
      onDone?.();
      router.push("/");
      router.refresh();
    }}>Sign out</button>
  );
}
