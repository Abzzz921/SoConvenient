import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { getCart } from "~/.server/retail";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { KIND_LABEL, QtyStepper } from "~/components/shop";
import { ActionButton, Empty, Notice } from "~/components/ui";
import { fileUrl, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  return q(getCart(await userCtx(args)));
}

export const meta = () => pageTitle("Basket");

export default function Basket() {
  const { baskets } = useLoaderData<typeof loader>();
  return (
    <div className="wrap wrap-mid section-tight theme-shop">
      <div className="stack stack-l">
        <header className="stack stack-s"><h1>Basket</h1>{baskets.length > 1 && <p className="muted">Each store is shopped and delivered as its own order, so you check out one store at a time.</p>}</header>
        {baskets.length === 0 ? (
          <Empty icon="basket" title="Your basket is empty" action={<Link className="btn btn-tangerine" to="/shop">Browse stores</Link>}>Add items from a store and they'll appear here.</Empty>
        ) : baskets.map((b) => {
          const buyable = b.items.filter((i) => i.purchasable);
          const below = b.minimumPence != null && b.itemsPence < b.minimumPence;
          return (
            <section key={b.branch_id} className="panel">
              <div className="panel-head">
                <div><Link to={`/shop/${b.branch_slug}`} style={{ textDecoration: "none" }}><h3>{b.branch_name}</h3></Link><span className="small muted">{KIND_LABEL[b.kind]}</span></div>
                <Link className="btn btn-ghost btn-s" to={`/shop/${b.branch_slug}`}><Icon name="plus" size={16} />Add more</Link>
              </div>
              <div className="panel-body stack">
                <div>
                  {b.items.map((i) => (
                    <div key={i.variant_id} className="line-item">
                      <Link className="thumb thumb-m" to={`/shop/${b.branch_slug}/${i.product_slug}`}>{i.image_key ? <img src={fileUrl(i.image_key)} alt="" loading="lazy" /> : <Icon name="bag" />}</Link>
                      <div className="grow stack stack-s">
                        <div><Link className="strong" to={`/shop/${b.branch_slug}/${i.product_slug}`} style={{ textDecoration: "none" }}>{i.name}</Link><div className="small muted">{[i.brand, i.label, i.unit].filter(Boolean).join(" · ")}</div></div>
                        {i.purchasable ? <div className="row"><QtyStepper variantId={i.variant_id} qty={i.qty} /><span className="small muted num">{gbp(i.unit_price_pence)} each</span></div>
                          : <div className="row row-s"><span className="small" style={{ color: "var(--red)" }}>No longer available</span><ActionButton action="cart.set" body={{ variant_id: i.variant_id, qty: 0 }} className="link small">Remove</ActionButton></div>}
                      </div>
                      <div className="num strong">{i.purchasable ? gbp(i.line_pence) : "—"}</div>
                    </div>
                  ))}
                </div>
                <div className="sums" style={{ maxWidth: 380, marginLeft: "auto", width: "100%" }}>
                  <div><span className="muted">Items</span><span className="num">{gbp(b.itemsPence)}</span></div>
                  <div><span className="muted">Shopping and delivery</span><span className="num">{b.feePence != null ? gbp(b.feePence) : "Not yet set"}</span></div>
                  <div className="total"><span>Total</span><span className="num">{b.totalPence != null ? gbp(b.totalPence) : "—"}</span></div>
                </div>
                {below && <Notice tone="warn">The minimum for this store is {gbp(b.minimumPence)} of items. Add {gbp(b.minimumPence! - b.itemsPence)} more to check out.</Notice>}
                {!b.checkoutOpen && <Notice icon="info">Ordering from this store isn't open yet. Your basket will be kept.</Notice>}
                <div className="row" style={{ justifyContent: "flex-end" }}>
                  {b.checkoutOpen && !below && buyable.length > 0
                    ? <Link className="btn btn-tangerine btn-l" to={`/checkout/${b.branch_id}`}>Check out {b.branch_name}<Icon name="arrow-right" size={18} /></Link>
                    : <button className="btn btn-l" disabled>Checkout unavailable</button>}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
