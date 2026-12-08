// Transactional email through the Resend HTTP API. When credentials are absent the
// function reports that truthfully; callers must never claim a message was sent.
import { emailConfigured } from "./settings";
import type { Ctx } from "./core";

export async function sendEmail(ctx: Pick<Ctx, "env">, to: string, subject: string, text: string): Promise<{ sent: boolean; reason?: string }> {
  if (!emailConfigured(ctx.env)) return { sent: false, reason: "Email is not configured." };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: ctx.env.EMAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { sent: false, reason: `Email provider responded ${res.status}.` };
    return { sent: true };
  } catch {
    return { sent: false, reason: "Email provider could not be reached." };
  }
}
