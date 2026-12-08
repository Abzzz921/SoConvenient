import { Link, useParams } from "react-router";
import { AuthCard, PASSWORD_HINT } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { ActionForm, Field } from "~/components/ui";

export const meta = () => pageTitle("Choose a new password");

export default function Reset() {
  const { token } = useParams();
  return (
    <AuthCard title="Choose a new password" sub="You'll be signed in on this device and signed out everywhere else." footer={<Link className="link" to="/forgot">Request a new link</Link>}>
      <ActionForm action="auth.reset" extra={{ token }} submit="Save password" submitClass="btn btn-l btn-block" onDone={() => window.location.assign("/account")}>
        <Field name="password" label="New password" type="password" required minLength={10} autoComplete="new-password" hint={PASSWORD_HINT} autoFocus />
      </ActionForm>
    </AuthCard>
  );
}
