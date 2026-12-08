import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { driverWorkspace } from "~/.server/orders";
import { DOCUMENT_KINDS } from "~/.server/providers";
import { pageTitle } from "~/components/shell";
import { ActionForm, Badge, Field, Notice, PageHead, Panel, StatusBadge } from "~/components/ui";
import { fmtDate } from "~/shared/format";
import { DocumentsPanel } from "~/routes/provider/shared";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  // Open to anyone with a shopper/driver profile (documents can be added while an application is pending); others start at /driver.
  const ws = await q(driverWorkspace(ctx));
  if (ws.profile === null) throw redirect("/driver");
  const p = ws.profile;
  return {
    profile: { status: p.status, legal_name: p.legal_name, phone: p.phone, base_postcode: p.base_postcode, vehicle: p.vehicle, areas: p.areas, checks_expire_at: p.checks_expire_at, staffShopper: p.is_staff_shopper === 1 },
    documents: ws.documents, kinds: DOCUMENT_KINDS.driver, now: ws.now,
  };
}

export const meta = () => pageTitle("Profile and documents");

export default function DriverProfile() {
  const d = useLoaderData<typeof loader>();
  const p = d.profile;
  const expired = p.checks_expire_at != null && p.checks_expire_at <= d.now;
  const editable = p.status === "approved" || p.status === "pending";
  return (
    <div className="stack stack-l">
      <PageHead title="Profile and documents"
        actions={<StatusBadge status={p.status} labels={{ pending: "Awaiting review" }} />} />
      {!editable && <Notice tone="warn">Your shopper/driver account is {p.status}, so these details can't be edited. <Link className="link" to="/driver">See the details</Link></Notice>}
      <Panel title="Your details">
        <div className="stack">
          <dl className="dl">
            <dt>Legal name</dt><dd>{p.legal_name}</dd>
            {!editable && (
              <>
                <dt>Phone</dt><dd>{p.phone}</dd>
                <dt>Base postcode</dt><dd>{p.base_postcode}</dd>
                <dt>Vehicle</dt><dd>{p.vehicle || "—"}</dd>
                <dt>Areas</dt><dd>{p.areas.join(", ") || "—"}</dd>
              </>
            )}
            {p.staffShopper && <><dt>Role</dt><dd>SoConvenient team shopper</dd></>}
            {p.checks_expire_at != null && <><dt>Checks valid until</dt><dd>{fmtDate(p.checks_expire_at)} {expired && <Badge tone="red">Expired</Badge>}</dd></>}
          </dl>
          {editable && (
            <ActionForm key={`${p.base_postcode}|${p.areas.join(",")}`} action="driver.profile" submit="Save details" success="Details saved.">
              <div className="fields-2">
                <Field label="Contact phone" name="phone" type="tel" autoComplete="tel" required defaultValue={p.phone} hint="Not shown to customers." />
                <Field label="Base postcode" name="base_postcode" autoComplete="postal-code" maxLength={10} required defaultValue={p.base_postcode} hint="A full UK postcode. It is checked before saving." />
              </div>
              <Field label="Vehicle" name="vehicle" maxLength={80} defaultValue={p.vehicle ?? ""} hint="Optional." />
              <Field label="Postcode areas you cover" name="areas" maxLength={600} defaultValue={p.areas.join(", ")} placeholder="RM, IG11, E6" hint="Optional. Separate areas with commas." />
            </ActionForm>
          )}
          <p className="small muted">Your legal name was given on your application. <Link className="link" to="/support">Contact support</Link> if it needs to change.</p>
        </div>
      </Panel>
      <DocumentsPanel context="driver" documents={d.documents} kinds={d.kinds} now={d.now} applicationStatus={p.status} />
    </div>
  );
}
