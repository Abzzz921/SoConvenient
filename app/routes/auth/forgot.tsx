import { useState } from "react";
import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { emailConfigured } from "~/.server/settings";
import { AuthCard } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { ActionForm, Field, Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  return { available: emailConfigured(ctx.env) };
}

export const meta = () => pageTitle("Reset your password");

export default function Forgot() {
  const { available } = useLoaderData<typeof loader>();
  const [sent, setSent] = useState(false);
  return (
    <AuthCard title="Reset your password" sub="Enter your email and we'll send a link to choose a new password." footer={<Link className="link" to="/signin">Back to sign in</Link>}>
      {!available ? <Notice tone="warn">Password recovery by email isn't available yet. Please <Link className="link" to="/support">contact support</Link> and we'll help you get back in.</Notice>
        : sent ? <Notice tone="ok">If that email belongs to an account, a reset link is on its way. It expires in 30 minutes.</Notice>
        : <ActionForm action="auth.forgot" submit="Send reset link" submitClass="btn btn-l btn-block" onDone={() => setSent(true)}><Field name="email" label="Email" type="email" required autoComplete="email" autoFocus /></ActionForm>}
    </AuthCard>
  );
}
