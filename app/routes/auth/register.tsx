import { useState } from "react";
import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { AuthCard, PASSWORD_HINT, safeNext } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { ActionForm, Choice, Field } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const next = safeNext(new URL(args.request.url).searchParams.get("next"));
  if (ctx.user) throw redirect(next);
  return { next };
}

export const meta = () => pageTitle("Create an account");

export default function Register() {
  const { next } = useLoaderData<typeof loader>();
  const [business, setBusiness] = useState(false);
  return (
    <AuthCard title="Create an account" sub="One account for booking, shopping and applying to work with us."
      footer={<>Already have an account? <Link className="link" to={`/signin?next=${encodeURIComponent(next)}`}>Sign in</Link></>}>
      <ActionForm action="auth.register" submit="Create account" submitClass="btn btn-block" onDone={() => window.location.assign(next)}>
        <fieldset>
          <legend>This account is for</legend>
          <div className="choices">
            <Choice name="account_type" value="individual" title="Me" checked={!business} onChange={() => setBusiness(false)} />
            <Choice name="account_type" value="business" title="A business" checked={business} onChange={() => setBusiness(true)} />
          </div>
        </fieldset>
        {business && <Field name="business_name" label="Business name" required maxLength={120} autoComplete="organization" />}
        <Field name="name" label="Your full name" required maxLength={100} autoComplete="name" />
        <Field name="email" label="Email" type="email" required autoComplete="email" />
        <Field name="phone" label="Mobile number (optional)" type="tel" autoComplete="tel" hint="So a provider or shopper can reach you about a job." />
        <Field name="password" label="Password" type="password" required autoComplete="new-password" minLength={10} hint={PASSWORD_HINT} />
        <p className="small muted">By creating an account you agree to our <Link className="link" to="/policies">policies</Link>.</p>
      </ActionForm>
    </AuthCard>
  );
}
