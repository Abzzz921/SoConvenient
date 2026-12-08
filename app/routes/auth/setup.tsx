import { useLoaderData, useParams, type LoaderFunctionArgs } from "react-router";
import { bootstrapTokenEmail } from "~/.server/auth";
import { ctxOf } from "~/.server/load";
import { AuthCard, PASSWORD_HINT } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { ActionForm, Field, Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  return { email: await bootstrapTokenEmail(ctx, args.params.token!) };
}

export const meta = () => pageTitle("Administrator set-up");

export default function Setup() {
  const { email } = useLoaderData<typeof loader>();
  const { token } = useParams();
  if (!email) {
    return (
      <AuthCard title="This set-up link isn't valid">
        <Notice tone="warn">Administrator set-up links work once and expire quickly. Generate a new one from the command line with <code>npm run admin:create</code>.</Notice>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Set up the administrator account" sub={<>This one-time link creates an administrator for <b>{email}</b>.</>}>
      <ActionForm action="auth.bootstrap" extra={{ token }} submit="Create administrator" submitClass="btn btn-l btn-block" onDone={() => window.location.assign("/admin")}>
        <Field name="name" label="Your full name" required maxLength={100} autoComplete="name" autoFocus />
        <Field name="password" label="Password" type="password" required minLength={10} autoComplete="new-password" hint={PASSWORD_HINT} />
      </ActionForm>
    </AuthCard>
  );
}
