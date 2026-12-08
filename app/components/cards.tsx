// Listing and product cards used across browse, search and profile pages.
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { PublicListing } from "~/.server/providers";
import { fileUrl, fmtDate, gbp } from "~/shared/format";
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
  const notes = [
    l.urgent_available === 1 ? "Takes urgent jobs" : null,
    l.miles != null ? `${l.miles < 1 ? "Under a mile" : `${l.miles.toFixed(l.miles < 10 ? 1 : 0)} miles`} away in a straight line` : null,
  ].filter(Boolean);
  return (
    <Link className="lrow" to={`/listing/${l.id}`}>
      <div className="thumb lrow-img">{l.image_key ? <img src={fileUrl(l.image_key)} alt="" loading="lazy" /> : <Avatar name={l.display_name} image={l.avatar_key} />}</div>
      <div className="stack stack-s grow">
        <div>
          <h3>{l.title}</h3>
          <span className="small muted">{l.parent_name ? `${l.parent_name} · ` : ""}{l.category_name}</span>
        </div>
        <div className="row row-s small">
          <span className="strong">{l.display_name}</span>
          <RatingLine rating={l.rating} count={l.review_count} />
        </div>
        {(l.online === 1 || notes.length > 0) && (
          <div className="row row-s small muted">
            {l.online === 1 && <Badge tone="green">Online now</Badge>}
            {notes.length > 0 && <span>{notes.join(" · ")}</span>}
          </div>
        )}
      </div>
      <div className="lrow-price"><span className="price">{priceLabel(l)}</span>{l.pricing_type === "fixed" && l.price_pence != null && <span className="small muted">Fixed price</span>}</div>
    </Link>
  );
}

export interface ReviewData { rating: number; author: string; created_at: number; body: string | null; listing_title?: string | null }
/** One published review as a plain row; put a list of them inside `<ul className="rows">`. */
export function ReviewRow({ r, children }: { r: ReviewData; children?: ReactNode }) {
  return (
    <li className="stack stack-s" style={{ padding: "14px 0" }}>
      <div className="row between"><span className="row row-s"><Stars value={r.rating} /><b>{r.author}</b></span><span className="small muted">{fmtDate(r.created_at)}</span></div>
      {r.listing_title && <span className="small muted">{r.listing_title}</span>}
      {r.body && <p className="soft" style={{ whiteSpace: "pre-wrap", maxWidth: "68ch" }}>{r.body}</p>}
      {children}
    </li>
  );
}

export interface ProductTileData { slug: string; name: string; brand: string | null; image_key: string | null; from_price: number; variant_count?: number; unit?: string | null; branch_slug?: string; branch_name?: string }
export function ProductTile({ p, branchSlug }: { p: ProductTileData; branchSlug: string }) {
  return (
    <Link className="pcard" to={`/shop/${branchSlug}/${p.slug}`}>
      <div className="pimg">{p.image_key ? <img src={fileUrl(p.image_key)} alt="" loading="lazy" /> : <Icon name="bag" size={40} strokeWidth={1.2} />}</div>
      <div>
        {p.brand && <div className="tiny muted">{p.brand}</div>}
        <div className="pname">{p.name}</div>
        {p.branch_name && <div className="small muted">{p.branch_name}</div>}
      </div>
      <div className="strong num">{(p.variant_count ?? 1) > 1 ? "From " : ""}{gbp(p.from_price)}{p.unit && (p.variant_count ?? 1) === 1 ? <span className="small muted" style={{ fontWeight: 400 }}> · {p.unit}</span> : null}</div>
    </Link>
  );
}
