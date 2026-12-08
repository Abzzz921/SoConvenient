import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { driverWorkspace } from "~/.server/orders";
import { DOCUMENT_KINDS } from "~/.server/providers";
import { pageTitle } from "~/components/shell";
import { Badge, PageHead, Panel, StatusBadge } from "~/components/ui";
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
  return (
    <div className="stack stack-l theme-shop">
      <PageHead title="Profile and documents" sub="The details SoConvenient holds for you as a shopper and driver, and the evidence behind your approval."
        actions={<StatusBadge status={p.status} labels={{ pending: "Awaiting review" }} />} />
      <Panel title="Your details">
        <dl className="dl">
          <dt>Legal name</dt><dd>{p.legal_name}</dd>
          <dt>Phone</dt><dd>{p.phone}</dd>
          <dt>Base postcode</dt><dd>{p.base_postcode}</dd>
          <dt>Vehicle</dt><dd>{p.vehicle || "—"}</dd>
          <dt>Areas</dt><dd>{p.areas.join(", ") || "—"}</dd>
          {p.staffShopper && <><dt>Role</dt><dd>SoConvenient team shopper</dd></>}
          {p.checks_expire_at != null && <><dt>Checks valid until</dt><dd>{fmtDate(p.checks_expire_at)} {expired && <Badge tone="red">Expired</Badge>}</dd></>}
        </dl>
        <p className="small muted" style={{ marginTop: 14 }}>
          Your phone number isn't shown to customers. <Link className="link" to="/support">Contact support</Link> if any of these details need to change.
        </p>
      </Panel>
      <DocumentsPanel context="driver" documents={d.documents} kinds={d.kinds} now={d.now} />
    </div>
  );
}
