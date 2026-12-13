// The service booking form: customers say what they need, where and when. SoConvenient finds the provider.
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { durationLabel, gbp, londonParts, parseGbp } from "~/shared/format";
import { hourlyLabour } from "~/shared/pricing";
import { Icon } from "./icons";
import { useRoot } from "./shell";
import { ActionForm, Check, Choice, DialogButton, Field, FieldError, MoneyField, Notice, SelectField, SubmitButton, TextareaField, Uploader, api } from "./ui";

export interface AddressOption { id: string; label: string | null; line1: string; line2?: string | null; city: string; postcode: string; notes?: string | null }

export function AddressForm({ address, onDone, submit = "Save address" }: { address?: AddressOption; onDone?: (id: string) => void; submit?: string }) {
  const { area } = useRoot();
  return (
    <ActionForm<{ id: string }> action="address.save" extra={address ? { id: address.id } : undefined} submit={submit} success="Address saved." onDone={(d) => onDone?.(d.id)}>
      <Field name="label" label="Label (optional)" placeholder="Home, Office…" maxLength={40} defaultValue={address?.label ?? ""} />
      <Field name="line1" label="Address line 1" required maxLength={120} autoComplete="address-line1" defaultValue={address?.line1} />
      <Field name="line2" label="Address line 2 (optional)" maxLength={120} autoComplete="address-line2" defaultValue={address?.line2 ?? ""} />
      <div className="fields-2">
        <Field name="city" label="Town or city" required maxLength={80} autoComplete="address-level2" defaultValue={address?.city} />
        <Field name="postcode" label="Postcode" required maxLength={10} autoComplete="postal-code" defaultValue={address?.postcode ?? area ?? ""} />
      </div>
      <TextareaField name="notes" label="Access notes (optional)" maxLength={300} placeholder="Door codes, parking, where to knock…" defaultValue={address?.notes ?? ""} style={{ minHeight: 72 }} />
    </ActionForm>
  );
}

export const addressLabel = (a: AddressOption) => `${a.label ? `${a.label} — ` : ""}${a.line1}, ${a.city} ${a.postcode}`;

interface PriceOption { price_pence: number; providers: number }
interface Preview { fixed: PriceOption[]; hourly: PriceOption[]; quotes: number }
export interface CategoryOption { id: string; name: string; parent: string | null }

export const BOOKING_KINDS = {
  instant: { title: "Instant", text: "As soon as possible. You see the provider's price before paying." },
  scheduled: { title: "Scheduled", text: "Pick a date and time. You see the provider's price before paying." },
  emergency: { title: "Emergency", text: "It can't wait. Several providers are asked at once." },
  quote: { title: "Get quotes", text: "For bigger or unusual jobs. Compare prices, then choose." },
} as const;
export type BookingKind = keyof typeof BOOKING_KINDS;
const people = (n: number) => `${n} approved ${n === 1 ? "provider" : "providers"}`;

export function BookingForm({ categories, initialCategory, initialKind, addresses, now }: {
  categories: CategoryOption[]; initialCategory: string | null; initialKind: BookingKind; addresses: AddressOption[]; now: number;
}) {
  const { servicesOpen, area } = useRoot();
  const navigate = useNavigate();
  const [categoryId, setCategoryId] = useState(initialCategory ?? "");
  const [kind, setKind] = useState<BookingKind>(initialKind);
  // An emergency nobody can take at a set price can still go out for quotes without losing its urgency.
  const [urgentQuotes, setUrgentQuotes] = useState(false);
  const [quoteTiming, setQuoteTiming] = useState<"scheduled" | "asap">("scheduled");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [hoursX2, setHoursX2] = useState(4);
  const [addressId, setAddressId] = useState((addresses.find((a) => a.postcode === area) ?? addresses[0])?.id ?? "");
  const [basisChoice, setBasisChoice] = useState<"fixed" | "hourly" | "">("");
  const [budget, setBudget] = useState("");
  const [fetched, setFetched] = useState<{ key: string; result: Preview | { error: string } } | null>(null);

  const urgent = kind === "emergency";
  const quoting = kind === "quote" || (urgent && urgentQuotes);
  const timing = kind === "scheduled" || (kind === "quote" && quoteTiming === "scheduled") ? "scheduled" : "asap";
  const ready = Boolean(categoryId && addressId) && (timing === "asap" || Boolean(date && time));
  const key = JSON.stringify([categoryId, timing, urgent, timing === "asap" ? "" : date, timing === "asap" ? "" : time, hoursX2, addressId]);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const t = setTimeout(async () => {
      const [category_id, when, isUrgent, day, start, hours_x2, address_id] = JSON.parse(key) as unknown[];
      const res = await api<Preview>("booking.preview", { category_id, timing: when, urgent: isUrgent, date: day, time: start, hours_x2, address_id, description: "", consent: false });
      if (live) setFetched({ key, result: res.ok ? res.data : { error: res.error.message } });
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [ready, key]);
  const preview = ready && fetched?.key === key ? fetched.result : null;
  const found = preview && !("error" in preview) ? preview : null;

  // Providers set the price. The customer only says how they'd like to be charged when both ways are offered, and may give a budget.
  const bases = found ? (["fixed", "hourly"] as const).filter((k) => found[k].length > 0) : [];
  const basis = quoting ? null : (bases.find((k) => k === basisChoice) ?? bases[0] ?? null);
  const steps = basis && found ? found[basis] : [];
  const from = steps[0]?.price_pence ?? null;
  const providers = steps.at(-1)?.providers ?? 0;
  const budgetPence = parseGbp(budget);
  const budgetBad = budget.trim() !== "" && budgetPence == null;
  const tooLow = budgetPence != null && from != null && budgetPence < from;
  const perHour = basis === "hourly" ? " an hour" : "";

  const today = londonParts(now).date;
  const maxDate = londonParts(now + 120 * 86_400_000).date;
  const pick = (k: BookingKind) => { setKind(k); setUrgentQuotes(false); };
  const askForQuotes = () => {
    if (urgent) return setUrgentQuotes(true);
    setQuoteTiming(timing);
    setKind("quote");
  };

  return (
    <ActionForm<{ id: string }> action="booking.create" submit={null}
      extra={{ category_id: categoryId, basis: quoting ? "quote" : (basis ?? ""), max_price_gbp: quoting ? "" : budget, timing, urgent, hours_x2: basis === "hourly" ? hoursX2 : "", address_id: addressId }}
      onDone={(d) => navigate(`/account/bookings/${d.id}`)}>
      <div className="split split-wide">
        <div className="stack stack-l">
          <section className="stack">
            <h2>What do you need?</h2>
            <SelectField name="category_id" label="Service" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
              <option value="">Choose a service</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.parent ? `${c.parent} — ` : ""}{c.name}</option>)}
            </SelectField>
            <fieldset>
              <legend>How would you like to book?</legend>
              <div className="choices" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))" }}>
                {(Object.keys(BOOKING_KINDS) as BookingKind[]).map((k) => (
                  <Choice key={k} name="kind_choice" value={k} title={BOOKING_KINDS[k].title} checked={kind === k} onChange={() => pick(k)}>{BOOKING_KINDS[k].text}</Choice>
                ))}
              </div>
            </fieldset>
            {urgent && <Notice tone="warn"><b>If anyone is in danger, call 999.</b> If you smell gas, call the National Gas Emergency Service on 0800 111 999.</Notice>}
            <TextareaField name="description" label="Describe the job" required maxLength={3000} placeholder="What needs doing, sizes or quantities, and anything that helps someone prepare." hint="Providers see this before they confirm. Leave out your phone number and address." />
            <div className="field"><span className="label">Photos (optional)</span><Uploader name="photo_keys" purpose="booking_photo" multiple label="Add photos" /></div>
          </section>
          <hr />

          <section className="stack">
            <h2>Where and when?</h2>
            {addresses.length > 0 ? (
              <SelectField name="address_choice" label="Address for the job" value={addressId} onChange={(e) => setAddressId(e.target.value)}>
                {addresses.map((a) => <option key={a.id} value={a.id}>{addressLabel(a)}</option>)}
              </SelectField>
            ) : <p className="muted">Add the address where the work will take place.</p>}
            <FieldError name="address_id" />
            <div><DialogButton label={addresses.length ? "Use a different address" : "Add an address"} title="Add an address">{(close) => <AddressForm onDone={(id) => { setAddressId(id); close(); }} />}</DialogButton></div>
            <p className="small muted">Your full address is shared only with the provider who takes the job.</p>
            {kind === "quote" && (
              <div className="choices">
                <Choice name="timing_choice" value="scheduled" title="Pick a date and time" checked={quoteTiming === "scheduled"} onChange={() => setQuoteTiming("scheduled")} />
                <Choice name="timing_choice" value="asap" title="As soon as possible" checked={quoteTiming === "asap"} onChange={() => setQuoteTiming("asap")} />
              </div>
            )}
            {timing === "scheduled" ? (
              <div className="fields-2">
                <Field name="date" label="Date" type="date" min={today} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} required />
                <Field name="time" label="Start time" type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} required hint="UK time" />
              </div>
            ) : <p className="small muted">{urgent ? "We'll ask providers who take emergencies and are online now." : "We'll ask providers who are online now."} Whoever confirms tells you how soon they can arrive.</p>}
          </section>
          <hr />

          <section className="stack" aria-live="polite">
            <h2>{quoting ? "Quotes" : "Price"}</h2>
            {!ready ? <p className="muted">Choose a service, address{timing === "scheduled" ? " and time" : ""} to see what's available.</p>
              : !preview ? <p className="muted row row-s"><span className="spinner" style={{ width: 14, height: 14 }} />Checking who's available…</p>
              : "error" in preview ? <Notice tone="warn">{preview.error}</Notice>
              : quoting ? (
                preview.quotes > 0
                  ? <Notice tone="ok">{people(preview.quotes)} can quote for this. We'll ask up to five at a time, and you compare their prices side by side.</Notice>
                  : <Notice tone="warn">No approved provider is free for this right now. You can still send the request and our team will look for someone.</Notice>
              ) : !basis ? (
                <div className="stack stack-s">
                  <Notice tone="warn">No approved provider is available {timing === "asap" ? "right now" : "at that time"}.</Notice>
                  <div><button type="button" className="btn btn-secondary" onClick={askForQuotes}>Ask for quotes instead</button></div>
                </div>
              ) : (
                <div className="stack">
                  <p className="soft">Each provider sets their own price. {people(providers)} can do this {timing === "asap" ? "now" : "then"}, from <b className="num">{gbp(from)}{perHour}</b>. You'll see the confirmed provider's exact price before you pay.</p>
                  {bases.length > 1 && (
                    <fieldset>
                      <legend>How would you like to be charged?</legend>
                      <div className="choices">
                        <Choice name="basis_choice" value="fixed" title="One price for the job" checked={basis === "fixed"} onChange={() => setBasisChoice("fixed")}>From {gbp(found!.fixed[0].price_pence)}</Choice>
                        <Choice name="basis_choice" value="hourly" title="By the hour" checked={basis === "hourly"} onChange={() => setBasisChoice("hourly")}>From {gbp(found!.hourly[0].price_pence)} an hour</Choice>
                      </div>
                    </fieldset>
                  )}
                  {basis === "hourly" && (
                    <SelectField name="hours_choice" label="How many hours do you need?" value={hoursX2} onChange={(e) => setHoursX2(Number(e.target.value))}>
                      {Array.from({ length: 24 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{durationLabel(n * 30)}</option>)}
                    </SelectField>
                  )}
                  <MoneyField name="budget" label={basis === "hourly" ? "Highest hourly rate (optional)" : "Your budget (optional)"} value={budget} onChange={(e) => setBudget(e.target.value)}
                    hint={basis === "hourly" ? "Only providers charging this or less an hour are asked." : "Only providers whose price is within it are asked."} />
                  {budgetBad && <Notice tone="warn">Enter an amount in pounds, for example 60 or 60.00.</Notice>}
                  {tooLow && <Notice tone="warn">No provider's price is within that budget. The lowest is {gbp(from)}{perHour}.</Notice>}
                  <p className="small muted">Not sure what it will cost? <button type="button" className="link" onClick={askForQuotes}>Ask for quotes instead</button>.</p>
                </div>
              )}
          </section>
        </div>

        <aside className="sticky">
          <div className="card stack">
            <h3>Your request</h3>
            <div className="sums">
              <div><span className="muted">Service</span><span>{categories.find((c) => c.id === categoryId)?.name ?? "Not chosen"}</span></div>
              <div><span className="muted">Booking</span><span>{BOOKING_KINDS[kind].title}</span></div>
              {basis === "hourly" && <div><span className="muted">Hours</span><span>{durationLabel(hoursX2 * 30)}</span></div>}
              {budgetPence != null && !quoting && <div><span className="muted">Your budget</span><span className="num">{gbp(budgetPence)}{perHour}</span></div>}
              {quoting ? <div className="total"><span>Price</span><span>Quoted to you</span></div>
                : from != null && <div className="total"><span>Price</span><span className="num">From {gbp(basis === "hourly" ? hourlyLabour(from, hoursX2) : from)}</span></div>}
              <div><span className="muted">Booking fee</span><span>None</span></div>
            </div>
            <ul className="small soft stack stack-s" style={{ listStyle: "none", padding: 0 }}>
              <li className="row row-s nowrap-row top"><Icon name="check" size={16} /><span>{quoting ? "Compare quotes, then choose one" : "A provider confirms they're free"}</span></li>
              <li className="row row-s nowrap-row top"><Icon name="check" size={16} /><span>See who it is and the final price</span></li>
              <li className="row row-s nowrap-row top"><Icon name="check" size={16} /><span>Pay to confirm the booking</span></li>
            </ul>
            <Check name="consent" required>
              {quoting ? "I'd like quotes. I understand nothing is charged unless I accept one and pay."
                : `I agree to be matched with an approved provider at their own price${budgetPence != null ? `, no more than ${gbp(budgetPence)}${perHour}` : ""}. I'll see who they are and their price before paying.`}
              {" "}I've read the <Link className="link" to="/policies" target="_blank">policies</Link>.
            </Check>
            {!servicesOpen && <Notice icon="info">Bookings haven't opened yet, so requests can't be sent at the moment.</Notice>}
            <SubmitButton className="btn btn-block" disabled={!servicesOpen || !ready || (!quoting && (!basis || tooLow || budgetBad))}>{quoting ? "Ask for quotes" : "Send request"}</SubmitButton>
            <p className="small muted">Nothing is charged now.</p>
          </div>
        </aside>
      </div>
    </ActionForm>
  );
}
