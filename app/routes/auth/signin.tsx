import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { AuthCard, safeNext } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { ActionForm, Field } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const next = safeNext(new URL(args.request.url).searchParams.get("next"));
  if (ctx.user) throw redirect(next);
  return { next };
}

export const meta = () => pageTitle("Sign in");

export default function SignIn() {
  const { next } = useLoaderData<typeof loader>();
  return (
    <AuthCard title="Welcome back" sub="Sign in to manage your bookings, orders and account."
      footer={<>New to SoConvenient? <Link className="link" to={`/register?next=${encodeURIComponent(next)}`}>Create an account</Link></>}>
      <ActionForm action="auth.login" submit="Sign in" submitClass="btn btn-l btn-block" onDone={() => window.location.assign(next)}>
        <Field name="email" label="Email" type="email" autoComplete="email" required autoFocus />
        <Field name="password" label="Password" type="password" autoComplete="current-password" required hint={<Link className="link" to="/forgot">Forgotten your password?</Link>} />
      </ActionForm>
    </AuthCard>
  );
}
