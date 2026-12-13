import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getUser } from "~/.server/admin";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, DialogButton, Field, Notice, PageHead, Panel, Stat, StatusBadge, TextareaField, Timeline } from "~/components/ui";
import { fmtDateTime, label } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "users.view");
  const id = args.params.id!;
  const d = await q(getUser(ctx, id));
  return {
    ...d,
    self: ctx.user.id === id,
    canManage: can(ctx.user, "users.manage"),
    canStaff: can(ctx.user, "staff.manage"),
    canApplications: can(ctx.user, "applications"),
  };
}

export const meta = () => pageTitle("User");

const STAFF_ROLES = [
  { role: "admin", name: "Administrator", about: "Full access, including refunds, finance, settings and staff roles." },
  { role: "operations", name: "Operations", about: "Applications, catalogue, categories, bookings, orders, custom requests and reviews." },
  { role: "support", name: "Support", about: "Support cases, custom requests and reviews, with read-only bookings and orders." },
] as const;

const AUDIT_LABELS: Record<string, string> = {
  "user.suspend": "Account suspended", "user.reactivate": "Account reactivated", "role.grant": "Staff role granted", "role.revoke": "Staff role removed",
  "provider.approve": "Provider application approved", "provider.reject": "Provider application rejected", "provider.suspend": "Provider suspended", "provider.reinstate": "Provider reinstated",
  "provider.category_review": "Category eligibility reviewed", "document.review": "Document reviewed",
  "driver.approve": "Shopper/driver application approved", "driver.reject": "Shopper/driver application rejected", "driver.suspend": "Shopper/driver suspended", "driver.reinstate": "Shopper/driver reinstated",
  "driver.provision_staff": "Provisioned as staff shopper",
};
const auditLabel = (action: string) => AUDIT_LABELS[action] ?? action.replace(/[._]/g, " ");

const REASON = { name: "reason", label: "Reason", type: "textarea", required: true, hint: "Recorded in the audit log." } as const;

export default function AdminUser() {
  const d = useLoaderData<typeof loader>();
  const u = d.user;
  const suspended = u.status === "suspended";
  const isStaff = d.roles.length > 0;
  return (
    <div className="stack stack-l">
      <PageHead back="/admin/users" backLabel="All users" title={u.name} actions={<StatusBadge status={u.status} />} />
      <div className="split">
        <div className="stack stack-l">
          <Panel title="Account">
            <dl className="dl">
              {d.contactRestricted ? <><dt>Contact</dt><dd className="muted">A provider's email and phone are shown only to operations staff and administrators.</dd></> : <>
              <dt>Email</dt>
              <dd>{u.email} <Badge tone={u.email_verified_at ? "green" : "yellow"}>{u.email_verified_at ? "Verified" : "Not verified"}</Badge></dd>
              <dt>Phone</dt><dd>{u.phone ?? <span className="muted">Not provided</span>}</dd>
              </>}
              <dt>Account type</dt><dd>{label(u.account_type)}</dd>
              {u.business_name && <><dt>Business</dt><dd>{u.business_name}</dd></>}
              <dt>Joined</dt><dd>{fmtDateTime(u.created_at)}</dd>
              <dt>Account ID</dt><dd className="small muted">{u.id}</dd>
            </dl>
          </Panel>

          <div className="stats" role="group" aria-label="Customer activity">
            <Stat value={d.stats.bookings} label="Service bookings" />
            <Stat value={d.stats.orders} label="Shopping orders" />
            <Stat value={d.stats.cases} label="Support cases" />
          </div>

          <Panel title="Marketplace profiles">
            {!d.provider && !d.driver ? <p className="muted small">This account has not applied to be a provider or a shopper/driver.</p> : (
              <div className="stack">
                {d.provider && (
                  <div className="row between">
                    <div><div className="strong">Service provider</div><div className="small muted">{d.provider.display_name}</div></div>
                    <div className="row row-s">
                      <StatusBadge status={d.provider.status} />
                      {d.canApplications && <Link className="btn btn-secondary btn-s" to={`/admin/applications/provider/${u.id}`}>Open application</Link>}
                    </div>
                  </div>
                )}
                {d.provider && d.driver && <hr />}
                {d.driver && (
                  <div className="row between">
                    <div><div className="strong">Shopper / driver</div>{d.driver.is_staff_shopper === 1 && <div className="small muted">Staff shopper, buying with company funds</div>}</div>
                    <div className="row row-s">
                      <StatusBadge status={d.driver.status} />
                      {d.canApplications && <Link className="btn btn-secondary btn-s" to={`/admin/applications/driver/${u.id}`}>Open application</Link>}
                    </div>
                  </div>
                )}
              </div>
            )}
          </Panel>

          <Panel title="Audit history">
            <Timeline events={[...d.history].reverse().map((h) => ({ type: auditLabel(h.action), note: h.reason, created_at: h.created_at, actor: h.actor }))} />
          </Panel>
        </div>

        <aside className="stack">
          <Panel title="Account status">
            <div className="stack">
              <p className="small muted">
                {suspended
                  ? "This account is suspended and can't sign in."
                  : "Suspending signs the person out everywhere and takes any provider or shopper profile offline."}
              </p>
              {d.self ? <p className="small muted">You can't change the status of your own account.</p>
                : !d.canManage ? <p className="small muted">Only administrators can suspend or reactivate accounts.</p>
                : suspended ? (
                  <ActionButton action="admin.user.status" body={{ user_id: u.id, status: "active" }} ask={[REASON]} title="Reactivate account" confirm={`${u.name} will be able to sign in again.`} success="Account reactivated">Reactivate account</ActionButton>
                ) : (
                  <ActionButton action="admin.user.status" body={{ user_id: u.id, status: "suspended" }} ask={[REASON]} className="btn btn-danger" title="Suspend account" confirm={`${u.name} will be signed out and unable to sign in until reactivated.`} success="Account suspended">Suspend account</ActionButton>
                )}
            </div>
          </Panel>

          <Panel title="Staff roles">
            {!d.canStaff ? (
              isStaff
                ? <p className="strong">{d.roles.map((r) => label(r)).join(", ")}</p>
                : <p className="small muted">No staff roles.</p>
            ) : (
              <div className="stack">
                {STAFF_ROLES.map((r) => {
                  const has = d.roles.includes(r.role);
                  return (
                    <div key={r.role} className="stack stack-s">
                      <div className="row between">
                        <span className="strong">{r.name}</span>
                        {has ? <Badge tone="green">Granted</Badge> : <Badge>Not granted</Badge>}
                      </div>
                      <p className="small muted">{r.about}</p>
                      <div>
                        {has ? (
                          <ActionButton action="admin.user.role" body={{ user_id: u.id, role: r.role, grant: false }} ask={[REASON]} className="btn btn-danger btn-s" title={`Remove ${r.name.toLowerCase()} role`}
                            confirm={`${u.name} loses this access immediately and is signed out everywhere.`} success="Role removed">Remove role</ActionButton>
                        ) : (
                          <ActionButton action="admin.user.role" body={{ user_id: u.id, role: r.role, grant: true }} ask={[REASON]} className="btn btn-secondary btn-s" title={`Grant ${r.name.toLowerCase()} role`}
                            confirm={`${u.name} will be able to open the administration area with this access.`} success="Role granted">Grant role</ActionButton>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>

          {d.canStaff && isStaff && (
            <Panel title="Staff shopper">
              <div className="stack">
                <p className="small muted">Lets this staff member shop and deliver orders, buying with company funds. It creates an approved shopper profile without the public application.</p>
                {d.driver?.is_staff_shopper === 1 && <Notice tone="ok">Provisioned as a staff shopper.</Notice>}
                {suspended ? <p className="small muted">Reactivate the account before provisioning it.</p> : (
                  <DialogButton label={d.driver?.is_staff_shopper === 1 ? "Update shopper details" : "Provision as staff shopper"} title="Staff shopper">
                    {(close) => (
                      <ActionForm action="admin.driver.provisionStaff" extra={{ user_id: u.id }} onDone={close} success="Staff shopper provisioned" submit="Provision" footer={<button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>}>
                        <Field label="Contact phone" name="phone" type="tel" autoComplete="off" defaultValue={u.phone ?? ""} required hint="Visible to staff on the orders this person fulfils, not to customers." />
                        <Field label="Base postcode" name="base_postcode" autoComplete="off" required hint="A full UK postcode. It is checked before saving." />
                        <TextareaField label="Reason" name="reason" required hint="Recorded in the audit log." />
                      </ActionForm>
                    )}
                  </DialogButton>
                )}
              </div>
            </Panel>
          )}
        </aside>
      </div>
    </div>
  );
}
