import { Link, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { ctxOf } from "~/.server/load";
import { getProduct } from "~/.server/retail";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { AddToBasket, markupNote } from "~/components/shop";
import { Notice } from "~/components/ui";
import { fileUrl, fmtDate } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const product = await getProduct(await ctxOf(args), args.params.branch!, args.params.product!);
  if (!product) throw data({ message: "Not found." }, { status: 404 });
  return product;
}

export const meta = ({ data: d }: { data?: { product: { name: string; description: string | null }; branch: { name: string } } }) =>
  pageTitle(d ? `${d.product.name} — ${d.branch.name}` : "Product", d?.product.description?.slice(0, 150));

export default function Product() {
  const { branch, product: p, variants, checkoutOpen } = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight theme-shop">
      <div className="stack stack-l">
        <Link className="back" to={`/shop/${branch.slug}`}><Icon name="arrow-left" size={16} />{branch.name}</Link>
        <div className="grid cols-2" style={{ "--gap": "clamp(20px, 4vw, 56px)", alignItems: "start" } as React.CSSProperties}>
          <div className="pcard"><div className="pimg" style={{ borderRadius: "var(--r-xl)" }}>{p.image_key ? <img src={fileUrl(p.image_key)} alt={p.name} /> : <Icon name="bag" size={96} strokeWidth={1} />}</div></div>
          <div className="stack stack-l">
            <header className="stack stack-s">
              <span className="eyebrow">{[p.brand, p.category].filter(Boolean).join(" · ") || branch.name}</span>
              <h1 style={{ fontSize: "clamp(1.7rem, 1.3rem + 1.6vw, 2.5rem)" }}>{p.name}</h1>
            </header>
            <AddToBasket variants={variants} orderable={p.orderable === 1} />
            {!checkoutOpen && <Notice icon="info">Ordering from this store isn't open yet. You can add items to your basket in the meantime.</Notice>}
            {p.description && <p className="soft" style={{ whiteSpace: "pre-wrap" }}>{p.description}</p>}
            <div className="card card-flat stack stack-s small">
              <p>{markupNote(branch.kind)}</p>
              <p className="muted">{p.checked_at ? `Shelf price recorded on ${fmtDate(p.checked_at)}${p.source ? ` (source: ${p.source})` : ""}.` : "The date this shelf price was recorded isn't available."} Prices and stock can change in store: if an item costs less you pay less, and you're never charged more without approving it first.</p>
              <p className="muted">Bought for you at {branch.name}, {branch.address}. SoConvenient is independent of the retailer.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
