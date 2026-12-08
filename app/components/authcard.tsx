import type { ReactNode } from "react";

export function AuthCard({ title, sub, children, footer }: { title: string; sub?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="wrap auth">
      <div className="auth-card stack stack-l">
        <div className="stack stack-s"><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>
        {children}
        {footer && <div className="small muted">{footer}</div>}
      </div>
    </div>
  );
}

/** Only same-site paths are accepted as a post-sign-in destination. */
export const safeNext = (next: string | null, fallback = "/account") => (next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : fallback);
export const PASSWORD_HINT = "At least 10 characters.";
