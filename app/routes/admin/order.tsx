import { useState } from "react";
import { data as httpError, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getThread } from "~/.server/comms";
import { can } from "~/.server/core";
import { q, staffCtx } from "~/.server/load";
import { eligibleDrivers, getOrder } from "~/.server/orders";
import { OrderView, type OrderData } from "~/components/order";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, DialogButton, MoneyField, Panel, StatusBadge, TextareaField, toast } from "~/components/ui";
import { fmtShort, gbp } from "~/shared/format";

type Driver = Awaited<ReturnType<typeof eligibleDrivers>>[number];

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "orders.view");
  const id = args.params.id!;
  const data = await q(getOrder(ctx, id));
  // Staff who are the customer or shopper on this order use their own view of it.
  if (data.viewer !== "staff") throw httpError({ message: "Not found." }, { status: 404 });
  const caps = { manage: can(ctx.user, "orders.manage"), refunds: can(ctx.user, "refunds") };
  const [thread, drivers] = await Promise.all([
    q(getThread(ctx, "order", id)),
    caps.manage && data.order.status === "placed" && !data.driver ? q(eligibleDrivers(ctx)) : Promise.resolve<Driver[]>([]),
  ]);
  return { data, thread, drivers, caps, me: ctx.user.id };
}

export const meta = () => pageTitle("Order");

/** Statuses from which the server lets staff take an order off its shopper, and cancel it. */
const UNASSIGNABLE = ["assigned", "shopping", "awaiting_substitution"];
const CANCELLABLE = ["pending_payment", "placed", "assigned", "shopping", "awaiting_substitution", "purchased", "en_route"];
interface Caps { manage: boolean; refunds: boolean }

export default function AdminOrder() {
  const { data, thread, drivers, caps, me } = useLoaderData<typeof loader>();
  return (
    <OrderView data={data} thread={thread} back="/admin/orders">
      <StaffTools data={data} drivers={drivers} caps={caps} me={me} />
      <Offers data={data} />
    </OrderView>
  );
}

function StaffTools({ data, drivers, caps, me }: { data: OrderData; drivers: Driver[]; caps: Caps; me: string }) {
  const o = data.order;
  const netPaid = o.paid_pence - o.refunded_pence;
  // A cancelled order should hold nothing, so everything still held can be returned; otherwise the cap is the order total.
  const cancelled = o.status === "cancelled";
  const refundable = cancelled ? netPaid : Math.min(netPaid, o.total_pence);
  const canOffer = caps.manage && o.status === "placed" && !data.driver;
  const canUnassign = caps.manage && Boolean(data.driver) && UNASSIGNABLE.includes(o.status);
  const canCancel = caps.manage && CANCELLABLE.includes(o.status);
  const canRefund = caps.refunds && refundable > 0;
  const others = canUnassign || canRefund || canCancel;

  return (
    <Panel title="Staff tools">
      <div className="stack">
        {!canOffer && !others && <p className="small muted">{caps.manage || caps.refunds ? "No staff action applies to this order in its current state." : "Your role can view this order but not change it."}</p>}

        {canOffer && (
          <div className="stack stack-s">
            <div className="label">Offer to a shopper</div>
            {drivers.length === 0 ? (
              <p className="small muted">There is no approved, active shopper with valid checks to offer this order to.</p>
            ) : (
              <>
                {drivers.map((dr) => (
                  <div key={dr.user_id} className="row between nowrap-row">
                    <div className="grow">
                      <div className="strong small">{dr.legal_name}{dr.user_id === me ? " (you)" : ""}</div>
                      <div className="row row-s" style={{ marginTop: 2 }}>
                        <Badge tone={dr.available ? "green" : "plain"}>{dr.available ? "Available" : "Not available"}</Badge>
                        <span className="tiny muted">{dr.is_staff_shopper === 1 ? "SoConvenient team · " : ""}{dr.active_orders} active {dr.active_orders === 1 ? "order" : "orders"}</span>
                      </div>
                    </div>
                    <ActionButton action="admin.order.offer" body={{ order_id: o.id, driver_id: dr.user_id }} className="btn btn-secondary btn-s"
                      title={dr.user_id === me ? "Take this order yourself?" : `Offer this order to ${dr.legal_name}?`}
                      confirm={dr.user_id === me ? "The order is assigned to you straight away and appears in your shopper dashboard." : "They are notified and can accept or decline. Until someone accepts, the order stays open to other available shoppers."}
                      confirmLabel={dr.user_id === me ? "Take order" : "Send offer"} success={dr.user_id === me ? "The order is yours." : "Offer sent."}
                      ask={[{ name: "reason", label: "Note for the audit log (optional)", type: "textarea" }]}>{dr.user_id === me ? "Take it" : "Offer"}</ActionButton>
                  </div>
                ))}
              </>
            )}
          </div>
        )}

        {canOffer && others && <hr />}

        {others && (
          <div className="stack stack-s">
            {canUnassign && (
              <ActionButton action="admin.order.unassign" body={{ order_id: o.id }} className="btn btn-secondary btn-block" title={`Take this order off ${data.driver?.name ?? "the shopper"}?`}
                confirm="The order goes back to the open queue for another shopper. Any replacement suggestions waiting on the customer are withdrawn, and the shopper is told."
                confirmLabel="Unassign shopper" success="Shopper unassigned. The order is open again."
                ask={[{ name: "reason", label: "Reason", type: "textarea", required: true, hint: "Recorded on the order and in the audit log." }]}>Unassign shopper</ActionButton>
            )}
            {canRefund && (
              <DialogButton label="Refund the customer" title="Refund the customer" className="btn btn-secondary btn-block">
                {(close) => <RefundForm entityType="order" entityId={o.id} maxPence={refundable} onDone={close}
                  note={cancelled
                    ? `This order is cancelled and ${gbp(refundable)} of the customer's payment is still held. The refund goes to their original payment method through Stripe.`
                    : "The refund goes to the customer's original payment method through Stripe. The order total is lowered by what Stripe actually returns. Items that weren't bought are refunded automatically — use this for goodwill or corrections."} />}
              </DialogButton>
            )}
            {canCancel && (
              <ActionButton action="admin.order.cancel" body={{ order_id: o.id }} className="btn btn-danger btn-block" title="Cancel this order?"
                confirm={netPaid > 0 ? `The customer${data.driver ? " and shopper are" : " is"} told why, and ${gbp(netPaid)} is refunded to the customer.${["purchased", "en_route"].includes(o.status) ? " The shopping has already been bought: cancelling now does not add the till receipt cost to the ledger or record a reimbursement for the shopper, so settle those separately." : ""}` : `The customer${data.driver ? " and shopper are" : " is"} told why. Nothing has been charged, so there is nothing to refund.`}
                confirmLabel="Cancel order" success="Order cancelled."
                ask={[{ name: "reason", label: "Reason", type: "textarea", required: true, hint: "Shared with the customer, and recorded in the audit log." }]}>Cancel order</ActionButton>
            )}
          </div>
        )}
        {caps.manage && data.driver && ["purchased", "en_route"].includes(o.status) && <p className="tiny muted">The shopping has been bought, so this order can no longer be moved to another shopper.</p>}
      </div>
    </Panel>
  );
}

function RefundForm({ entityType, entityId, maxPence, note, onDone }: { entityType: "booking" | "order"; entityId: string; maxPence: number; note: string; onDone: () => void }) {
  // One key per opening of the dialog: submitting the same form twice can never refund twice.
  const [idemKey] = useState(() => crypto.randomUUID());
  return (
    <ActionForm<{ duplicate?: boolean }> action="admin.refund" extra={{ entity_type: entityType, entity_id: entityId, idem_key: idemKey }} submit="Issue refund" submitClass="btn btn-danger"
      onDone={(r) => { toast(r.duplicate ? "That refund had already been issued. Nothing more was refunded." : "Refund issued."); onDone(); }}>
      <p className="small soft">{note}</p>
      <MoneyField name="amount_gbp" label="Amount to refund" required hint={`Up to ${gbp(maxPence)}.`} />
      <TextareaField name="reason" label="Reason" required maxLength={500} hint="Recorded in the audit log." />
    </ActionForm>
  );
}

function Offers({ data }: { data: OrderData }) {
  return (
    <Panel title="Offers to shoppers" flush>
      {data.offers.length === 0 ? (
        <div className="panel-body"><p className="small muted">This order hasn't been offered to a named shopper.</p></div>
      ) : (
        <div className="rows">
          {data.offers.map((f) => (
            <div key={f.id} className="row between nowrap-row" style={{ padding: "12px 18px" }}>
              <div className="grow">
                <div className="strong small">{f.legal_name}</div>
                <div className="tiny muted">Offered {fmtShort(f.created_at)}</div>
              </div>
              <StatusBadge status={f.status} labels={{ offered: "Awaiting reply" }} />
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
