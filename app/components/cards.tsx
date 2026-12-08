// Listing and product cards used across browse, search and profile pages.
import { Link } from "react-router";
import type { PublicListing } from "~/.server/providers";
import { fileUrl, gbp } from "~/shared/format";
import { Icon, Stars } from "./icons";
import { Badge } from "./ui";

export type ListingCardData = Omit<PublicListing, "lat" | "lng" | "areas"> & { areas: string[] };

export function priceLabel(l: { pricing_type: string; price_pence: number | null }) {
  if (l.pricing_type === "quote" || l.price_pence == null) return "Quote on request";
  return l.pricing_type === "hourly" ? `${gbp(l.price_pence)} / hr` : gbp(l.price_pence);
}

export function Avatar({ name, image, large }: { name: string; image: string | null; large?: boolean }) {
  return <span className={large ? "avatar avatar-l" : "avatar"}>{image ? <img src={fileUrl(image)} alt="" /> : name.trim().charAt(0).toUpperCase()}</span>;
}

export function RatingLine({ rating, count }: { rating: number | null; count: number }) {
  if (!count || rating == null) return <span className="small muted">No reviews yet</span>;
  return <span className="row row-s small"><Stars value={rating} size={14} /><span className="strong num">{rating.toFixed(1)}</span><span className="muted">({count})</span></span>;
}

export function ListingCard({ l }: { l: ListingCardData }) {
  return (
    <Link className="lcard" to={`/listing/${l.id}`}>
      {l.image_key && <div className="thumb" style={{ aspectRatio: "16 / 10", width: "100%" }}><img src={fileUrl(l.image_key)} alt="" loading="lazy" /></div>}
      <div className="row nowrap-row">
        <Avatar name={l.display_name} image={l.avatar_key} />
        <div className="grow"><div className="strong" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.display_name}</div><RatingLine rating={l.rating} count={l.review_count} /></div>
      </div>
      <div className="stack stack-s grow">
        <h3 style={{ fontSize: "1.08rem" }}>{l.title}</h3>
        <span className="small muted">{l.parent_name ? `${l.parent_name} · ` : ""}{l.category_name}</span>
      </div>
      <div className="row row-s">
        {l.online === 1 && <Badge tone="green">Online now</Badge>}
        {l.urgent_available === 1 && <Badge tone="orange">Urgent jobs</Badge>}
        {l.miles != null && <span className="small muted">{l.miles < 1 ? "Under a mile" : `${l.miles.toFixed(l.miles < 10 ? 1 : 0)} miles`} away in a straight line</span>}
      </div>
      <div className="row between"><span className="price">{priceLabel(l)}</span><span className="small muted">{l.pricing_type === "fixed" ? "Fixed price" : l.pricing_type === "hourly" ? "Hourly rate" : "Priced per job"}</span></div>
    </Link>
  );
}

export interface ProductTileData { slug: string; name: string; brand: string | null; image_key: string | null; from_price: number; variant_count?: number; unit?: string | null; branch_slug?: string; branch_name?: string }
export function ProductTile({ p, branchSlug }: { p: ProductTileData; branchSlug: string }) {
  return (
    <Link className="pcard" to={`/shop/${branchSlug}/${p.slug}`}>
      <div className="pimg">{p.image_key ? <img src={fileUrl(p.image_key)} alt="" loading="lazy" /> : <Icon name="bag" size={44} strokeWidth={1.2} />}</div>
      <div>
        {p.brand && <div className="tiny muted" style={{ textTransform: "uppercase", letterSpacing: "0.06em" }}>{p.brand}</div>}
        <div className="pname">{p.name}</div>
        {p.branch_name && <div className="small muted">{p.branch_name}</div>}
      </div>
      <div className="strong num">{(p.variant_count ?? 1) > 1 ? "From " : ""}{gbp(p.from_price)}{p.unit && (p.variant_count ?? 1) === 1 ? <span className="small muted" style={{ fontWeight: 400 }}> · {p.unit}</span> : null}</div>
    </Link>
  );
}
