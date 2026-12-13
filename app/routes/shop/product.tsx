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
    <div className="wrap section-tight">
      <div className="stack stack-l">
        <Link className="back" to={`/shop/${branch.slug}`}><Icon name="arrow-left" size={16} />{branch.name}</Link>
        {/* Without a licensed photograph the page is text only: no stand-in picture. */}
        <div className={p.image_key ? "grid cols-2" : undefined} style={{ "--gap": "clamp(20px, 4vw, 56px)", alignItems: "start", maxWidth: p.image_key ? undefined : 640 } as React.CSSProperties}>
          {p.image_key && <div className="pcard"><div className="pimg"><img src={fileUrl(p.image_key)} alt={p.name} /></div></div>}
          <div className="stack stack-l">
            <header className="stack stack-s">
              <h1>{p.name}</h1>
              {(p.brand || p.category) && <p className="muted">{[p.brand, p.category].filter(Boolean).join(" · ")}</p>}
            </header>
            <AddToBasket variants={variants} orderable={p.orderable === 1} />
            {!checkoutOpen && <Notice icon="info">Ordering from this store isn't open yet. You can add items to your basket in the meantime.</Notice>}
            {p.description && <p className="soft" style={{ whiteSpace: "pre-wrap" }}>{p.description}</p>}
            <hr />
            <div className="stack stack-s small muted">
              <p>{markupNote(branch.kind)}</p>
              <p>{p.checked_at ? `Shelf price recorded on ${fmtDate(p.checked_at)}${p.source ? ` (source: ${p.source})` : ""}.` : "The date this shelf price was recorded isn't available."} Prices and stock can change in store: if an item costs less you pay less, and you're never charged more without approving it first.</p>
              <p>Bought for you at {branch.name}, {branch.address}. SoConvenient is independent of the retailer.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
