// Product card used across stores and search.
import { Link } from "react-router";
import { fileUrl, gbp } from "~/shared/format";
import { Icon } from "./icons";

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
