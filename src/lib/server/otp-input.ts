import "server-only";
import { z } from "zod";
import { normaliseEmail, normalisePhone, USERNAME_RE, type OtpTarget } from "./auth";

export const OtpSendBody = z
  .object({ channel: z.enum(["phone", "email"]), value: z.string().min(3).max(254), username: z.string().max(30) })
  .strict();
export const OtpVerifyBody = OtpSendBody.extend({ code: z.string().regex(/^\d{6}$/) }).strict();

export function toTarget(channel: "phone" | "email", value: string): OtpTarget | null {
  if (channel === "phone") {
    const v = normalisePhone(value);
    return v ? { channel, value: v } : null;
  }
  const v = normaliseEmail(value);
  return v ? { channel, value: v } : null;
}

export const validUsername = (u: string) => USERNAME_RE.test(u);

export function targetKey(t: OtpTarget): string {
  return `${t.channel}:${t.value}`;
}
