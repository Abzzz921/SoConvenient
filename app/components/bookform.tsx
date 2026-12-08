// The service booking request form, used for both "choose this provider" and automatic matching.
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { durationLabel, gbp, londonParts } from "~/shared/format";
import { hourlyLabour } from "~/shared/pricing";
import type { ListingCardData } from "./cards";
import { useRoot } from "./shell";
import { ActionForm, Check, Choice, DialogButton, Field, FieldError, MoneyField, Notice, Panel, SelectField, SubmitButton, TextareaField, Uploader, api } from "./ui";

export interface AddressOption { id: string; label: string | null; line1: string; line2?: string | null; city: string; postcode: string; notes?: string | null }

export function AddressForm({ address, onDone, submit = "Save address" }: { address?: AddressOption; onDone?: (id: string) => void; submit?: string }) {
  return (
    <ActionForm<{ id: string }> action="address.save" extra={address ? { id: address.id } : undefined} submit={submit} success="Address saved." onDone={(d) => onDone?.(d.id)}>
      <Field name="label" label="Label (optional)" placeholder="Home, Office…" maxLength={40} defaultValue={address?.label ?? ""} />
      <Field name="line1" label="Address line 1" required maxLength={120} autoComplete="address-line1" defaultValue={address?.line1} />
      <Field name="line2" label="Address line 2 (optional)" maxLength={120} autoComplete="address-line2" defaultValue={address?.line2 ?? ""} />
      <div className="fields-2">
        <Field name="city" label="Town or city" required maxLength={80} autoComplete="address-level2" defaultValue={address?.city} />
        <Field name="postcode" label="Postcode" required maxLength={10} autoComplete="postal-code" defaultValue={address?.postcode} />
      </div>
      <TextareaField name="notes" label="Access notes (optional)" maxLength={300} placeholder="Door codes, parking, where to knock…" defaultValue={address?.notes ?? ""} style={{ minHeight: 72 }} />
    </ActionForm>
  );
}

export const addressLabel = (a: AddressOption) => `${a.label ? `${a.label} — ` : ""}${a.line1}, ${a.city} ${a.postcode}`;

interface Preview { eligible: number; minPricePence: number | null; maxPricePence: number | null }
export interface CategoryOption { id: string; name: string; parent: string | null }

export function BookingForm({ listing, categories, initialCategory, addresses, now }: {
  listing?: ListingCardData; categories?: CategoryOption[]; initialCategory?: string | null; addresses: AddressOption[]; now: number;
}) {
  const { servicesOpen } = useRoot();
  const navigate = useNavigate();
  const manual = Boolean(listing);
  const [categoryId, setCategoryId] = useState(initialCategory ?? "");
  const [basis, setBasis] = useState<"fixed" | "hourly" | "quote">(listing?.pricing_type ?? "fixed");
  const [timing, setTiming] = useState<"asap" | "scheduled">("scheduled");
  const [urgent, setUrgent] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const minX2 = listing?.min_minutes ? Math.max(1, Math.ceil(listing.min_minutes / 30)) : 2;
  const [hoursX2, setHoursX2] = useState(minX2);
  const [addressId, setAddressId] = useState(addresses[0]?.id ?? "");
  const [maxPrice, setMaxPrice] = useState("");
  const [fetched, setPreview] = useState<Preview | { error: string } | null>(null);

  const effectiveTiming = urgent ? "asap" : timing;
  const ready = Boolean(addressId) && (effectiveTiming === "asap" || (date && time)) && (manual || categoryId);
  const preview = ready ? fetched : null;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const t = setTimeout(async () => {
      const res = await api<Preview>("booking.preview", {
        mode: manual ? "manual" : "auto", listing_id: listing?.id ?? "", category_id: categoryId, basis, max_price_gbp: maxPrice, timing: effectiveTiming, urgent, date, time,
        hours_x2: basis === "hourly" ? hoursX2 : "", address_id: addressId, description: "", consent: false,
      });
      if (live) setPreview(res.ok ? res.data : { error: res.error.message });
    }, 450);
    return () => { live = false; clearTimeout(t); };
  }, [ready, manual, listing?.id, categoryId, basis, maxPrice, effectiveTiming, urgent, date, time, hoursX2, addressId]);

  const today = londonParts(now).date;
  const maxDate = londonParts(now + 120 * 86_400_000).date;
  const rate = listing ? (urgent && listing.urgent_price_pence != null ? listing.urgent_price_pence : listing.price_pence) : null;
  const estimate = listing && rate != null ? (basis === "hourly" ? hourlyLabour(rate, hoursX2) : rate) : null;
  const unit = basis === "hourly" ? " per hour" : "";

  return (
    <ActionForm<{ id: string }> action="booking.create" submit={null}
      extra={{ mode: manual ? "manual" : "auto", listing_id: listing?.id ?? "", category_id: categoryId, basis, timing: effectiveTiming, urgent, hours_x2: basis === "hourly" ? hoursX2 : "", address_id: addressId }}
      onDone={(d) => navigate(`/account/bookings/${d.id}`)}>
      <div className="split split-wide">
        <div className="stack stack-l">
          {!manual && categories && (
            <Panel title="What do you need?">
              <div className="stack">
                <SelectField name="category_choice" label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
                  <option value="">Choose a category</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.parent ? `${c.parent} — ` : ""}{c.name}</option>)}
                </SelectField>
                <fieldset>
                  <legend>How would you like to be charged?</legend>
                  <div className="choices">
                    <Choice name="basis_choice" value="fixed" title="Fixed price" checked={basis === "fixed"} onChange={() => setBasis("fixed")}>One price for the whole job.</Choice>
                    <Choice name="basis_choice" value="hourly" title="Hourly rate" checked={basis === "hourly"} onChange={() => setBasis("hourly")}>Pay for the hours you book.</Choice>
                    <Choice name="basis_choice" value="quote" title="Get a quote" checked={basis === "quote"} onChange={() => setBasis("quote")}>A provider prices it for your approval.</Choice>
                  </div>
                </fieldset>
                {basis !== "quote" && (
                  <MoneyField name="max_price_gbp" label={basis === "hourly" ? "Highest hourly rate you agree to pay" : "Highest price you agree to pay"} value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} required
                    hint="We only offer your job to providers at or below this. You're never matched above it." />
                )}
              </div>
            </Panel>
          )}

          <Panel title="When?">
            <div className="stack">
              <div className="choices">
                <Choice name="timing_choice" value="scheduled" title="Pick a date and time" checked={effectiveTiming === "scheduled"} onChange={() => { setTiming("scheduled"); setUrgent(false); }} />
                <Choice name="timing_choice" value="asap" title="As soon as possible" checked={effectiveTiming === "asap"} onChange={() => setTiming("asap")}>Offered to providers who are online now.</Choice>
              </div>
              {effectiveTiming === "scheduled" && (
                <div className="fields-2">
                  <Field name="date" label="Date" type="date" min={today} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} required />
                  <Field name="time" label="Start time" type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} required hint="UK time" />
                </div>
              )}
              {(!manual || listing?.urgent_available === 1) && (
                <label className="check">
                  <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
                  <span><b>This is urgent</b><br /><span className="small muted">Goes only to providers who take urgent jobs, with a shorter time to respond{listing?.urgent_price_pence != null ? `. Urgent price: ${gbp(listing.urgent_price_pence)}${unit}` : ""}.</span></span>
                </label>
              )}
              {basis === "hourly" && (
                <SelectField name="hours_choice" label="How long do you need?" value={hoursX2} onChange={(e) => setHoursX2(Number(e.target.value))}>
                  {Array.from({ length: 25 - minX2 }, (_, i) => minX2 + i).map((n) => <option key={n} value={n}>{durationLabel(n * 30)}</option>)}
                </SelectField>
              )}
            </div>
          </Panel>

          <Panel title="Where?">
            <div className="stack">
              {addresses.length > 0 ? (
                <SelectField name="address_choice" label="Address for the job" value={addressId} onChange={(e) => setAddressId(e.target.value)}>
                  {addresses.map((a) => <option key={a.id} value={a.id}>{addressLabel(a)}</option>)}
                </SelectField>
              ) : <p className="muted">Add the address where the work will take place.</p>}
              <FieldError name="address_id" />
              <div><DialogButton label={addresses.length ? "Use a different address" : "Add an address"} title="Add an address">{(close) => <AddressForm onDone={(id) => { setAddressId(id); close(); }} />}</DialogButton></div>
              <p className="small muted">Your full address is shared with a provider only after they accept the job.</p>
            </div>
          </Panel>

          <Panel title="Describe the job">
            <div className="stack">
              <TextareaField name="description" label="What needs doing?" required maxLength={3000} placeholder="The more detail, the better the provider can prepare." />
              <div className="field"><span className="label">Photos (optional)</span><Uploader name="photo_keys" purpose="booking_photo" multiple label="Add photos" /></div>
            </div>
          </Panel>
        </div>

        <aside className="sticky">
          <div className="card stack">
            <h3>{manual ? "Your request" : "Automatic matching"}</h3>
            {listing && (
              <div className="sums">
                <div><span className="muted">{listing.display_name}</span><span>{listing.title}</span></div>
                <div><span className="muted">{basis === "hourly" ? "Rate" : basis === "fixed" ? "Price" : "Pricing"}</span><span className="num">{rate != null && basis !== "quote" ? `${gbp(rate)}${basis === "hourly" ? " / hr" : ""}` : "Quote"}</span></div>
                {basis === "hourly" && <div><span className="muted">Time booked</span><span>{durationLabel(hoursX2 * 30)}</span></div>}
                {estimate != null && basis !== "quote" && <div className="total"><span>Total if accepted</span><span className="num">{gbp(estimate)}</span></div>}
              </div>
            )}
            {!ready ? <p className="small muted">Choose {manual ? "a time and address" : "a category, time and address"} to check who's available.</p>
              : !preview ? <p className="small muted row row-s"><span className="spinner" style={{ width: 14, height: 14 }} />Checking availability…</p>
              : "error" in preview ? <Notice tone="warn">{preview.error}</Notice>
              : preview.eligible === 0 ? <Notice tone="warn">{manual ? "This provider isn't available for that time and address. Try another time, or use automatic matching." : "No approved provider is available for this right now. Try another time, a different pricing option, or send us a custom request."}</Notice>
              : manual ? <Notice tone="ok">{listing!.display_name} is available for this. They still need to accept your request.</Notice>
              : <Notice tone="ok">{preview.eligible} approved {preview.eligible === 1 ? "provider is" : "providers are"} available{preview.minPricePence != null ? `, priced ${preview.minPricePence === preview.maxPricePence ? `at ${gbp(preview.minPricePence)}` : `from ${gbp(preview.minPricePence)} to ${gbp(preview.maxPricePence)}`}${unit}` : ""}. {basis !== "quote" && !maxPrice ? "Enter your price limit to continue." : "We'll offer your job to the best match first."}</Notice>}
            <Check name="consent" required>
              {basis === "quote" ? "I'd like a quote. I understand nothing is charged unless I accept it."
                : manual ? `I agree to pay ${estimate != null ? gbp(estimate) : "the price shown"} if ${listing!.display_name} accepts.`
                : `I agree to be matched with an approved provider at or below my limit${maxPrice ? ` of £${maxPrice}${unit}` : ""}.`}
              {" "}I've read the <Link className="link" to="/policies" target="_blank">policies</Link>.
            </Check>
            {!servicesOpen && <Notice icon="info">Bookings haven't opened yet, so requests can't be sent at the moment.</Notice>}
            <SubmitButton className="btn btn-cobalt btn-l btn-block" disabled={!servicesOpen || !addressId}>Send request</SubmitButton>
            <p className="small muted">Nothing is charged now. You pay only after a provider accepts{basis === "quote" ? " and you approve their quote" : ""}.</p>
          </div>
        </aside>
      </div>
    </ActionForm>
  );
}
