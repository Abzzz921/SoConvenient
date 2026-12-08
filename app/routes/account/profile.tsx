import { useState } from "react";
import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listSessions } from "~/.server/auth";
import { one } from "~/.server/core";
import { q, userCtx } from "~/.server/load";
import { emailConfigured } from "~/.server/settings";
import { PASSWORD_HINT } from "~/components/authcard";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Choice, Field, PageHead, Panel } from "~/components/ui";
import { fmtDateTime } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const [profile, sessions] = await Promise.all([
    one<{ name: string; email: string; phone: string | null; account_type: string; business_name: string | null }>(ctx.db, "SELECT name, email, phone, account_type, business_name FROM users WHERE id = ?", ctx.user.id),
    q(listSessions(ctx)),
  ]);
  return { profile: profile!, sessions, verified: ctx.user.emailVerified, emailAvailable: emailConfigured(ctx.env) };
}

export const meta = () => pageTitle("Profile and security");

export default function Profile() {
  const { profile, sessions, verified, emailAvailable } = useLoaderData<typeof loader>();
  const [business, setBusiness] = useState(profile.account_type === "business");
  return (
    <div className="stack stack-l">
      <PageHead title="Profile and security" />
      <Panel title="Your details">
        <ActionForm action="profile.update" submit="Save changes" success="Profile updated.">
          <fieldset>
            <legend>Account type</legend>
            <div className="choices">
              <Choice name="account_type" value="individual" title="Individual" checked={!business} onChange={() => setBusiness(false)} />
              <Choice name="account_type" value="business" title="Business" checked={business} onChange={() => setBusiness(true)} />
            </div>
          </fieldset>
          {business && <Field name="business_name" label="Business name" required maxLength={120} defaultValue={profile.business_name ?? ""} />}
          <div className="fields-2">
            <Field name="name" label="Full name" required maxLength={100} defaultValue={profile.name} autoComplete="name" />
            <Field name="phone" label="Mobile number" type="tel" defaultValue={profile.phone ?? ""} autoComplete="tel" />
          </div>
        </ActionForm>
      </Panel>
      <Panel title="Email">
        <div className="row between">
          <div><b>{profile.email}</b><br />{verified ? <Badge tone="green">Confirmed</Badge> : <Badge tone="yellow">Not confirmed</Badge>}</div>
          {!verified && emailAvailable && <ActionButton action="auth.resendVerification" className="btn btn-secondary btn-s" success="Confirmation email sent.">Send confirmation email</ActionButton>}
        </div>
        {!verified && !emailAvailable && <p className="small muted" style={{ marginTop: 12 }}>Confirmation emails aren't available at the moment.</p>}
      </Panel>
      <Panel title="Change password">
        <ActionForm action="auth.password" submit="Change password" success="Password changed. Other devices have been signed out." resetOnDone>
          <div className="fields-2">
            <Field name="current" label="Current password" type="password" required autoComplete="current-password" />
            <Field name="password" label="New password" type="password" required minLength={10} autoComplete="new-password" hint={PASSWORD_HINT} />
          </div>
        </ActionForm>
      </Panel>
      <Panel title="Signed-in devices">
        <div className="stack">
          <p className="soft">{sessions.length} active {sessions.length === 1 ? "session" : "sessions"}.</p>
          <ul className="small muted stack stack-s">{sessions.map((s, i) => <li key={i}>Signed in {fmtDateTime(s.created_at)}</li>)}</ul>
          {sessions.length > 1 ? <div><ActionButton action="auth.signOutEverywhere" className="btn btn-secondary" confirm="Sign out of every other device? You'll stay signed in here." confirmLabel="Sign out other devices" success="Other devices signed out.">Sign out other devices</ActionButton></div>
            : <p className="small muted">This is your only signed-in device.</p>}
        </div>
      </Panel>
    </div>
  );
}
