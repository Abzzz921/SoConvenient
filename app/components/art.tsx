// Category photography. Files live in /public/img; sources and licences are recorded in ASSETS.md.
// The pictures are decorative: the label beside each one carries the meaning, so alt text is empty.
import { Link } from "react-router";
import { CategoryIcon } from "./icons";

const PHOTOS = new Set([
  "trades-repairs", "home-maintenance", "cleaning", "personal-shopping", "delivery-courier", "removals-transport", "automotive", "beauty-personal-care",
  "gardening", "pet-services", "technology-it", "professional-services", "education-tutoring", "events", "health-fitness", "business-services",
  "care-assistance", "food-drink", "urgent-services", "waste-recycling", "security", "digital-services", "shopping",
]);
export const hasPhoto = (slug: string | null | undefined): slug is string => !!slug && PHOTOS.has(slug);

/** Categories shown first on the home page, in this order, when they exist in the taxonomy. */
export const FEATURED = ["trades-repairs", "cleaning", "beauty-personal-care", "automotive", "professional-services"];

export function Photo({ slug, sizes, eager }: { slug: string; sizes: string; eager?: boolean }) {
  return <img src={`/img/${slug}-s.webp`} srcSet={`/img/${slug}-s.webp 700w, /img/${slug}.webp 1400w`} sizes={sizes} width={700} height={525} alt="" loading={eager ? "eager" : "lazy"} decoding="async" />;
}

export interface TileCategory { slug: string; name: string; icon: string | null; description?: string | null }
/** A category as a photograph with its name beneath. Categories without a photograph fall back to their icon. */
export function CategoryTile({ c }: { c: TileCategory }) {
  return (
    <Link className="tile" to={`/services/${c.slug}`}>
      <span className="ph">{hasPhoto(c.slug) ? <Photo slug={c.slug} sizes="(min-width: 1000px) 280px, (min-width: 700px) 31vw, 46vw" /> : <CategoryIcon name={c.icon} size={30} />}</span>
      <span><b>{c.name}</b>{c.description && <small>{c.description}</small>}</span>
    </Link>
  );
}
