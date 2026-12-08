import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { verifyEmail } from "~/.server/auth";
import { ctxOf } from "~/.server/load";
import { AuthCard } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { Notice } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  return { verified: await verifyEmail(ctx, args.params.token!), signedIn: Boolean(ctx.user) };
}

export const meta = () => pageTitle("Confirm your email");

export default function Verify() {
  const { verified, signedIn } = useLoaderData<typeof loader>();
  return (
    <AuthCard title={verified ? "Email confirmed" : "This link didn't work"}>
      {verified ? <Notice tone="ok">Thanks — your email address is confirmed.</Notice>
        : <Notice tone="warn">The link is invalid, has expired or has already been used. You can request a new one from your account.</Notice>}
      <Link className="btn btn-l btn-block" to={signedIn ? "/account" : "/signin"}>{signedIn ? "Go to your account" : "Sign in"}</Link>
    </AuthCard>
  );
}
