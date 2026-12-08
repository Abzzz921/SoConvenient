// Shopping-specific controls: quantity steppers, add-to-basket and store hours.
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { WEEKDAYS, gbp, londonParts, minutesLabel } from "~/shared/format";
import { Icon } from "./icons";
import { useRoot } from "./shell";
import { Badge, useAction } from "./ui";

export type StoreHours = Record<string, [number, number] | null>;

/** Today's recorded opening hours. Missing days are reported as unknown, never guessed. */
export function todayHours(hours: StoreHours, now: number): string {
  const wd = String(londonParts(now).weekday);
  if (!(wd in hours)) return "Opening hours not recorded for today";
  const h = hours[wd];
  return h ? `Open today ${minutesLabel(h[0])}–${minutesLabel(h[1])}` : "Closed today";
}

export function HoursTable({ hours }: { hours: StoreHours }) {
  const days = [1, 2, 3, 4, 5, 6, 0];
  if (!days.some((d) => String(d) in hours)) return <p className="small muted">Opening hours haven't been recorded for this store.</p>;
  return (
    <dl className="dl small">
      {days.map((d) => {
        const h = hours[String(d)];
        return [<dt key={`t${d}`}>{WEEKDAYS[d]}</dt>, <dd key={`d${d}`} className="num">{!(String(d) in hours) ? "Not recorded" : h ? `${minutesLabel(h[0])}–${minutesLabel(h[1])}` : "Closed"}</dd>];
      })}
    </dl>
  );
}

export const KIND_LABEL: Record<string, string> = { grocery: "Groceries", general: "General retail" };
export const markupNote = (kind: string) => kind === "grocery"
  ? "Prices are the store's shelf price plus our 20% service markup."
  : "Prices are the store's shelf price plus our service markup: 20% on the first £30 of each item and 10% on anything above.";

/** Changes the quantity of a basket line on the server; 0 removes it. */
export function QtyStepper({ variantId, qty, max = 99 }: { variantId: string; qty: number; max?: number }) {
  const { run, busy } = useAction();
  const set = (n: number) => void run("cart.set", { variant_id: variantId, qty: n });
  return (
    <div className="qty" aria-busy={busy}>
      <button type="button" aria-label={qty === 1 ? "Remove from basket" : "Decrease quantity"} disabled={busy} onClick={() => set(qty - 1)}><Icon name={qty === 1 ? "trash" : "minus"} size={16} /></button>
      <output aria-label="Quantity">{qty}</output>
      <button type="button" aria-label="Increase quantity" disabled={busy || qty >= max} onClick={() => set(qty + 1)}><Icon name="plus" size={16} /></button>
    </div>
  );
}

export interface VariantOption { id: string; label: string; unit: string | null; availability: string; price_pence: number }

export function AddToBasket({ variants, orderable }: { variants: VariantOption[]; orderable: boolean }) {
  const { user } = useRoot();
  const { pathname } = useLocation();
  const { run, busy } = useAction();
  const firstAvailable = variants.find((v) => v.availability !== "out_of_stock") ?? variants[0];
  const [variantId, setVariantId] = useState(firstAvailable?.id ?? "");
  const [qty, setQty] = useState(1);
  const chosen = variants.find((v) => v.id === variantId);
  if (!variants.length) return <p className="muted">This product has no sizes available at the moment.</p>;
  return (
    <div className="stack">
      {variants.length > 1 || variants[0].label ? (
        <fieldset>
          <legend>Choose an option</legend>
          <div className="choices">
            {variants.map((v) => (
              <label key={v.id} className="choice">
                <input type="radio" name="variant" value={v.id} checked={variantId === v.id} disabled={v.availability === "out_of_stock"} onChange={() => setVariantId(v.id)} />
                <b>{v.label || "Standard"}</b>
                <span>{[v.unit, gbp(v.price_pence)].filter(Boolean).join(" · ")}{v.availability === "out_of_stock" ? " · Out of stock" : ""}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {chosen && (
        <div className="row">
          <span className="display num" style={{ fontSize: "2.2rem" }}>{gbp(chosen.price_pence)}</span>
          {chosen.unit && <span className="muted">{chosen.unit}</span>}
          {chosen.availability === "in_stock" ? <Badge tone="green">Recorded in stock</Badge> : chosen.availability === "out_of_stock" ? <Badge tone="red">Out of stock</Badge> : <Badge>Stock checked in store</Badge>}
        </div>
      )}
      {!orderable ? <p className="muted">This item is listed for information and can't be ordered online.</p>
        : chosen?.availability === "out_of_stock" ? <p className="muted">This option is recorded as out of stock.</p>
        : !user ? <Link className="btn btn-tangerine btn-l" to={`/signin?next=${encodeURIComponent(pathname)}`}>Sign in to add to basket</Link>
        : (
          <div className="row">
            <div className="qty">
              <button type="button" aria-label="Decrease quantity" disabled={qty <= 1} onClick={() => setQty(qty - 1)}><Icon name="minus" size={16} /></button>
              <output aria-label="Quantity">{qty}</output>
              <button type="button" aria-label="Increase quantity" disabled={qty >= 99} onClick={() => setQty(qty + 1)}><Icon name="plus" size={16} /></button>
            </div>
            <button type="button" className="btn btn-tangerine btn-l" disabled={busy || !chosen} onClick={() => void run("cart.set", { variant_id: variantId, qty, add: true }, { success: "Added to your basket." })}>
              {busy ? <span className="spinner" /> : <Icon name="basket" size={18} />}Add to basket
            </button>
          </div>
        )}
    </div>
  );
}
