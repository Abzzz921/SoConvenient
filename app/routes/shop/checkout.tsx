import { useState } from "react";
import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { checkoutQuote } from "~/.server/retail";
import { AddressForm } from "~/components/bookform";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionForm, Blockers, Check, Choice, DialogButton, FieldError, Notice, Panel, SubmitButton } from "~/components/ui";
import { fmtSlot, gbp, minutesLabel } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  const quote = await q(checkoutQuote(ctx, args.params.branchId!));
  if (!quote.lines.length) throw redirect("/basket");
  return quote;
}

export const meta = () => pageTitle("Checkout");

export default function Checkout() {
  const c = useLoaderData<typeof loader>();
  const covered = c.addresses.filter((a) => a.covered === 1);
  const [addressId, setAddressId] = useState(covered[0]?.id ?? "");
  const buyable = c.lines.filter((l) => l.purchasable);
  const skipped = c.lines.filter((l) => !l.purchasable);
  const days = [...new Set(c.slots.map((s) => s.date))];
  const canPlace = c.open && !c.belowMinimum && c.totalPence != null && buyable.length > 0 && c.slots.length > 0 && Boolean(addressId);
  return (
    <div className="wrap section-tight theme-shop">
      <div className="stack stack-l">
        <header>
          <Link className="back" to="/basket"><Icon name="arrow-left" size={16} />Basket</Link>
          <div className="stack stack-s"><span className="eyebrow">Checkout</span><h1>{c.branch.name}</h1></div>
        </header>
        {!c.open && (
          <Notice tone="warn">
            Ordering from this store isn't open yet, so this order can't be placed. Nothing will be charged.
            {c.blockers.length > 0 && <div style={{ marginTop: 8 }}><b>Staff view — outstanding before launch:</b><Blockers items={c.blockers} /></div>}
          </Notice>
        )}
        <ActionForm<{ id: string; url: string }> action="order.place" submit={null} extra={{ branch_id: c.branch.id, address_id: addressId, expected_total_pence: c.totalPence ?? 0 }} onDone={(d) => window.location.assign(d.url)}>
          <div className="split split-wide">
            <div className="stack stack-l">
              <Panel title="Deliver to">
                <div className="stack">
                  {c.addresses.length > 0 ? (
                    <div className="choices">
                      {c.addresses.map((a) => (
                        <Choice key={a.id} name="address_choice" value={a.id} title={a.label ?? a.line1} checked={addressId === a.id} disabled={a.covered !== 1} onChange={() => setAddressId(a.id)}>
                          {a.line1}, {a.city} {a.postcode}{a.covered !== 1 ? " — outside our delivery area" : ""}
                        </Choice>
                      ))}
                    </div>
                  ) : <p className="muted">Add a delivery address to continue.</p>}
                  <FieldError name="address_id" />
                  {c.addresses.length > 0 && covered.length === 0 && <Notice tone="warn">None of your saved addresses are in our delivery area{c.coverage.length ? ` (postcodes starting ${c.coverage.join(", ")})` : ""}.</Notice>}
                  <div><DialogButton label="Add an address" title="Add a delivery address">{(close) => <AddressForm onDone={(id) => { setAddressId(id); close(); }} />}</DialogButton></div>
                </div>
              </Panel>
              <Panel title="Delivery window">
                {c.slots.length === 0 ? <p className="muted">No delivery windows are available in the next week.</p> : (
                  <div className="stack">
                    {days.map((d) => (
                      <fieldset key={d}>
                        <legend>{fmtSlot(d, 0, 0).split(",").slice(0, 2).join(",")}</legend>
                        <div className="choices">
                          {c.slots.filter((s) => s.date === d).map((s) => (
                            <Choice key={`${s.date}|${s.slot_id}`} name="slot" value={`${s.date}|${s.slot_id}`} title={`${minutesLabel(s.start_min)}–${minutesLabel(s.end_min)}`} required>
                              {s.remaining <= 3 ? `${s.remaining} left` : "Available"}
                            </Choice>
                          ))}
                        </div>
                      </fieldset>
                    ))}
                    <FieldError name="slot" />
                  </div>
                )}
              </Panel>
              <Panel title="If something isn't available">
                <div className="choices">
                  <Choice name="substitution_pref" value="ask" title="Ask me first" defaultChecked>Your shopper suggests a replacement and you approve or decline it.</Choice>
                  <Choice name="substitution_pref" value="refund" title="Just refund it">No replacements. Anything unavailable is taken off your order.</Choice>
                </div>
              </Panel>
            </div>
            <aside className="sticky">
              <div className="card stack">
                <h3>Order summary</h3>
                <div>
                  {buyable.map((l) => (
                    <div key={l.variant_id} className="row between nowrap-row small" style={{ padding: "6px 0", alignItems: "flex-start" }}>
                      <span className="grow">{l.qty} × {l.name}{l.label ? ` (${l.label})` : ""}</span><span className="num">{gbp(l.line_pence)}</span>
                    </div>
                  ))}
                </div>
                {skipped.length > 0 && <p className="small muted">Not included: {skipped.map((l) => l.name).join(", ")} (no longer available).</p>}
                <div className="sums">
                  <div><span className="muted">Items</span><span className="num">{gbp(c.itemsPence)}</span></div>
                  <div><span className="muted">Shopping and delivery</span><span className="num">{c.feePence != null ? gbp(c.feePence) : "Not yet set"}</span></div>
                  <div className="total"><span>Total to pay</span><span className="num">{c.totalPence != null ? gbp(c.totalPence) : "—"}</span></div>
                </div>
                {c.belowMinimum && <Notice tone="warn">The minimum for this store is {gbp(c.minimumPence)} of items.</Notice>}
                <Check name="consent" required>I agree to pay the total shown and I've read the <Link className="link" to="/policies" target="_blank">policies</Link>. If shelf prices are lower or items are unavailable, the difference is refunded.</Check>
                <SubmitButton className="btn btn-tangerine btn-l btn-block" disabled={!canPlace}><Icon name="lock" size={18} />Pay {c.totalPence != null ? gbp(c.totalPence) : ""}</SubmitButton>
                <p className="small muted">You'll pay securely on Stripe's checkout page. Your order is placed once payment succeeds.</p>
              </div>
            </aside>
          </div>
        </ActionForm>
      </div>
    </div>
  );
}
