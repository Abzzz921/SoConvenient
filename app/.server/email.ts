// Transactional email through the Resend HTTP API. When credentials are absent the
// function reports that truthfully; callers must never claim a message was sent.
import { emailConfigured } from "./settings";
import { all, run, type Ctx } from "./core";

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

const ALERT_MAX_AGE = 6 * 3_600_000;

/**
 * Send the email copy of transaction alerts queued by `notifyStmt`. Runs after the request that created them
 * (and from cron), so a failure here can never undo or delay the booking, order or payment itself.
 * Each alert is claimed before sending and is sent at most once; the outcome recorded is the real one.
 * Only a confirmed address on an active account is emailed, and an alert too old to be useful is not sent late.
 */
export async function deliverNotificationEmails(ctx: Pick<Ctx, "env" | "db" | "now" | "origin">, limit = 20): Promise<{ sent: number; failed: number; skipped: number }> {
  const out = { sent: 0, failed: 0, skipped: 0 };
  if (!emailConfigured(ctx.env)) return out;
  const due = await all<{ id: string; title: string; body: string | null; link: string | null; created_at: number; email: string; email_verified_at: number | null; status: string }>(
    ctx.db,
    `SELECT n.id, n.title, n.body, n.link, n.created_at, u.email, u.email_verified_at, u.status
     FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.email_state = 'pending' ORDER BY n.created_at LIMIT ?`,
    limit);
  // Links are only included when they point at the real site (cron has no request origin of its own).
  const base = ctx.env.APP_URL || (ctx.origin.includes("cron.internal") ? null : ctx.origin);
  for (const n of due) {
    if (!(await run(ctx.db, "UPDATE notifications SET email_state = 'sending' WHERE id = ? AND email_state = 'pending'", n.id))) continue;
    let state: "sent" | "failed" | "skipped" = "skipped";
    if (n.email_verified_at != null && n.status === "active" && n.created_at > ctx.now - ALERT_MAX_AGE) {
      const where = base && n.link ? `${base}${n.link}` : "Sign in to SoConvenient to see the details.";
      const res = await sendEmail(ctx, n.email, n.title, [n.body, where, "— SoConvenient"].filter(Boolean).join("\n\n"));
      state = res.sent ? "sent" : "failed";
    }
    await run(ctx.db, "UPDATE notifications SET email_state = ?, emailed_at = ? WHERE id = ?", state, state === "sent" ? ctx.now : null, n.id);
    out[state]++;
  }
  return out;
}
