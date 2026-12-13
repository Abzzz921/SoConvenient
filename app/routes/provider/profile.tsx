import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { DOCUMENT_KINDS, getProviderWorkspace, listCategories } from "~/.server/providers";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Check, Field, Notice, PageHead, Panel, SelectField, StatusBadge, TextareaField, Uploader } from "~/components/ui";
import { fileUrl, fmtDate } from "~/shared/format";
import { ADDRESS_HINT, DocumentsPanel, type ProviderProfile } from "./shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  // Open to anyone with a provider profile (documents can be added while an application is pending); applicants without one start at /provider.
  const ws = await q(getProviderWorkspace(ctx));
  if (!ws) throw redirect("/provider");
  const p = ws.profile as unknown as ProviderProfile;
  const all = await listCategories(ctx.db, "service", true);
  const byId = new Map(all.map((c) => [c.id, c]));
  const held = new Map(ws.categories.map((c) => [c.category_id, c.status]));
  // Categories that can be applied for (the server's rule) and aren't already pending or approved.
  const requestable = all
    .filter((c) => c.active === 1 && (c.parent_id === null || (c.regulated === 1 && byId.get(c.parent_id)?.regulated === 0)))
    .filter((c) => !held.has(c.id) || held.get(c.id) === "rejected")
    .map((c) => ({ id: c.id, name: c.parent_id ? `${byId.get(c.parent_id)?.name ?? ""} › ${c.name}` : c.name, regulated: c.regulated === 1 }));
  return {
    profile: {
      status: p.status, type: p.type, display_name: p.display_name, legal_name: p.legal_name, company_number: p.company_number, bio: p.bio, phone: p.phone, business_address: p.business_address,
      base_postcode: p.base_postcode, uk_wide: p.uk_wide === 1, areas: p.areas, avatar_key: p.avatar_key,
    },
    categories: ws.categories, requestable, documents: ws.documents, kinds: DOCUMENT_KINDS.provider, now: ctx.now,
  };
}

export const meta = () => pageTitle("Profile and documents");

export default function ProviderProfilePage() {
  const d = useLoaderData<typeof loader>();
  const p = d.profile;
  const editable = p.status === "approved" || p.status === "pending";
  return (
    <div className="stack stack-l">
      <PageHead title="Profile and documents"
        actions={p.status === "approved" ? undefined : <StatusBadge status={p.status} labels={{ pending: "Awaiting review" }} />} />
      {editable && !p.business_address && <Notice tone="warn"><b>Add your business address to receive work.</b> Customers must be told it before they pay, so you aren't matched with anyone until it's here.</Notice>}
      {!editable && <Notice tone="warn">Your provider account is {p.status}, so your profile can't be edited. <Link className="link" to="/provider">See the details</Link></Notice>}

      <Panel title="Your profile">
        {editable ? (
          <ActionForm key={p.avatar_key ?? "no-photo"} action="provider.profile" submit="Save profile" success="Profile saved.">
            <div className="row row-l">
              <span className="avatar avatar-l">{p.avatar_key ? <img src={fileUrl(p.avatar_key)} alt="" /> : p.display_name.trim().charAt(0).toUpperCase() || "?"}</span>
              <div className="grow" style={{ flexBasis: 220 }}>
                <Uploader name="avatar_key" purpose="avatar" label={p.avatar_key ? "Replace your photo or logo" : "Add a photo or logo"} />
              </div>
              {p.avatar_key && <ActionButton action="provider.avatar.remove" className="btn btn-ghost btn-s" confirm="Your photo is deleted and your initial is shown instead." confirmLabel="Remove photo" success="Photo removed.">Remove photo</ActionButton>}
            </div>
            <Field label="Trading name" name="display_name" maxLength={80} required defaultValue={p.display_name} />
            <TextareaField label="About you and your work" name="bio" maxLength={1500} defaultValue={p.bio ?? ""} hint="Seen by our team when they allocate work." />
            <div className="fields-2">
              <Field label="Contact phone" name="phone" type="tel" autoComplete="tel" required defaultValue={p.phone} hint="For our team only. Customers reach you through booking messages." />
              <Field label="Base postcode" name="base_postcode" autoComplete="postal-code" maxLength={10} required defaultValue={p.base_postcode} hint="Used to find requests near you. Never shown to customers." />
            </div>
            <TextareaField label="Business address" name="business_address" maxLength={250} required autoComplete="street-address" defaultValue={p.business_address ?? ""} hint={ADDRESS_HINT} style={{ minHeight: 72 }} />
            <fieldset className="stack stack-s">
              <legend>Where do you work?</legend>
              <Check name="uk_wide" defaultChecked={p.uk_wide}>I can take work anywhere in the UK</Check>
              <Field label="Postcode areas you cover" name="areas" maxLength={600} defaultValue={p.areas.join(", ")} placeholder="RM, IG11, E6" hint="Separate areas with commas. Needed unless you work UK-wide." />
            </fieldset>
          </ActionForm>
        ) : (
          <dl className="dl">
            <dt>Trading name</dt><dd>{p.display_name}</dd>
            <dt>About</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.bio || "—"}</dd>
            <dt>Phone</dt><dd>{p.phone}</dd>
            <dt>Business address</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.business_address || "—"}</dd>
            <dt>Base postcode</dt><dd>{p.base_postcode}</dd>
            <dt>Coverage</dt><dd>{p.uk_wide ? "UK-wide" : p.areas.join(", ") || "—"}</dd>
          </dl>
        )}
      </Panel>

      <Panel title="Business details">
        <dl className="dl">
          <dt>Registered as</dt><dd>{p.type === "company" ? "A company" : "An individual"}</dd>
          <dt>Legal name</dt><dd>{p.legal_name}</dd>
          {p.company_number && <><dt>Company no.</dt><dd>{p.company_number}</dd></>}
        </dl>
        <p className="small muted" style={{ marginTop: 14 }}>These were given on your application. A customer sees them only once you've confirmed their booking. <Link className="link" to="/support">Contact support</Link> if they need to change.</p>
      </Panel>

      <Panel title="Service categories" flush>
        <div className="panel-body">
          <p className="muted small">You can only list services in categories SoConvenient has approved for you. Each is reviewed separately, and an approval can carry an expiry date tied to your evidence.</p>
        </div>
        {d.categories.length === 0 ? <div className="panel-body rule"><p className="muted small">No categories requested yet.</p></div> : (
          <ul className="rows rule">
            {d.categories.map((c) => {
              const expired = c.status === "approved" && c.expires_at != null && c.expires_at <= d.now;
              return (
                <li key={c.category_id} className="row between top" style={{ padding: "12px 18px" }}>
                  <div className="stack stack-s grow">
                    <span className="strong">{c.name}</span>
                    {c.regulated === 1 && <span className="small muted">Regulated{c.required_checks ? ` — checks required: ${c.required_checks}` : ""}</span>}
                    {c.status === "approved" && c.expires_at != null && <span className="small muted">{expired ? "Approval expired" : "Approved until"} {fmtDate(c.expires_at)}</span>}
                    {c.note && <span className="small soft">Reviewer's note: {c.note}</span>}
                  </div>
                  {expired ? <Badge tone="red">Expired</Badge> : <StatusBadge status={c.status} labels={{ pending: "Awaiting review", rejected: "Not approved" }} />}
                </li>
              );
            })}
          </ul>
        )}
        {editable && d.requestable.length > 0 && (
          <div className="panel-body rule">
            <ActionForm action="provider.requestCategory" submit="Request category" submitClass="btn btn-secondary" success="Request sent for review." resetOnDone>
              <SelectField label="Request another category" name="category_id" defaultValue="" required hint="Add supporting documents below for anything that needs a licence, qualification or insurance.">
                <option value="" disabled>Choose a category</option>
                {d.requestable.map((c) => <option key={c.id} value={c.id}>{c.name}{c.regulated ? " (regulated)" : ""}</option>)}
              </SelectField>
            </ActionForm>
          </div>
        )}
      </Panel>

      <DocumentsPanel context="provider" documents={d.documents} kinds={d.kinds} now={d.now} />
    </div>
  );
}
