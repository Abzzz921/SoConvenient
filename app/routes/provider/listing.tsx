import { useState } from "react";
import { Link, data, redirect, useLoaderData, useNavigate, type LoaderFunctionArgs } from "react-router";
import { q, userCtx } from "~/.server/load";
import { getOwnListing, listableCategories } from "~/.server/providers";
import { getSettings } from "~/.server/settings";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Check, Choice, Field, FieldError, MoneyField, Notice, PageHead, Panel, SelectField, StatusBadge, TextareaField, Uploader, toast } from "~/components/ui";
import { durationLabel, fileUrl, fmtDate, penceToInput } from "~/shared/format";

interface ListingRow {
  id: string; category_id: string; title: string; description: string; pricing_type: "fixed" | "hourly" | "quote"; price_pence: number | null; min_minutes: number | null;
  duration_minutes: number; urgent_available: number; urgent_price_pence: number | null; allow_manual: number; allow_auto: number; status: string; moderation_note: string | null;
  image_key: string | null; updated_at: number;
}

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await userCtx(args);
  if (ctx.user.provider !== "approved") throw redirect("/provider");
  const id = args.params.id!;
  const [categories, settings] = await Promise.all([q(listableCategories(ctx)), getSettings(ctx.db)]);
  let listing: ListingRow | null = null;
  if (id !== "new") {
    const row = (await q(getOwnListing(ctx, id))) as ListingRow | null;
    if (!row) throw data({ message: "Not found." }, { status: 404 });
    listing = {
      id: row.id, category_id: row.category_id, title: row.title, description: row.description, pricing_type: row.pricing_type, price_pence: row.price_pence, min_minutes: row.min_minutes,
      duration_minutes: row.duration_minutes, urgent_available: row.urgent_available, urgent_price_pence: row.urgent_price_pence, allow_manual: row.allow_manual, allow_auto: row.allow_auto,
      status: row.status, moderation_note: row.moderation_note, image_key: row.image_key, updated_at: row.updated_at,
    };
  }
  const categoryId = listing?.category_id ?? null;
  return { listing, categories, categoryOk: categoryId == null || categories.some((c) => c.id === categoryId), tipsEnabled: settings.tips_enabled };
}

export const meta = () => pageTitle("Listing");

type Data = ReturnType<typeof useLoaderData<typeof loader>>;

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240, 300, 360, 480, 600, 720, 1440];
const MIN_HOURS = Array.from({ length: 24 }, (_, i) => (i + 1) * 30); // half-hour steps up to 12 hours

export default function ProviderListing() {
  const d = useLoaderData<typeof loader>();
  const l = d.listing;
  return (
    <div className="stack stack-l">
      <PageHead back="/provider/listings" backLabel="Listings" title={l ? l.title : "New listing"}
        sub={l ? `Last updated ${fmtDate(l.updated_at)}` : "Saved as a draft. Customers see nothing until you publish it."}
        actions={l ? <StatusBadge status={l.status} /> : undefined} />
      {l && <Visibility listing={l} categoryOk={d.categoryOk} />}
      {d.categories.length === 0 && (
        <Notice tone="warn">You don't have a currently approved service category, so this listing can't be saved or published. <Link className="link" to="/provider/profile">Check your categories</Link></Notice>
      )}
      {/* Keyed so the form restarts from the stored values after a first save or a new photo. */}
      <Editor key={l ? `${l.id}:${l.image_key ?? ""}` : "new"} d={d} />
    </div>
  );
}

function Visibility({ listing: l, categoryOk }: { listing: ListingRow; categoryOk: boolean }) {
  if (l.status === "suspended") {
    return <Notice tone="error"><b>Suspended by SoConvenient.</b>{l.moderation_note ? ` ${l.moderation_note}` : ""} This listing is hidden and can't be edited or published. <Link className="link" to="/support">Contact support</Link></Notice>;
  }
  return (
    <Panel title="Visibility" actions={l.status === "published"
      ? <ActionButton action="listing.publish" body={{ id: l.id, publish: false }} className="btn btn-secondary btn-s" confirm="Unpublish this listing? Customers won't be able to find or book it until you publish it again." confirmLabel="Unpublish" success="Listing unpublished.">Unpublish</ActionButton>
      : <ActionButton action="listing.publish" body={{ id: l.id, publish: true }} className="btn btn-s" success="Listing published." disabled={!categoryOk}>Publish listing</ActionButton>}>
      <div className="stack stack-s">
        {l.status === "published"
          ? categoryOk
            ? <p className="small soft">Published. Customers can find this listing.</p>
            : <Notice tone="warn">Published, but hidden from customers because your approval for its category is missing or has expired.</Notice>
          : <p className="small soft">Draft. Customers can't see this listing yet.</p>}
        {l.moderation_note && <p className="small soft">Note from SoConvenient: {l.moderation_note}</p>}
      </div>
    </Panel>
  );
}

function Editor({ d }: { d: Data }) {
  const l = d.listing;
  const navigate = useNavigate();
  const [pricing, setPricing] = useState<"fixed" | "hourly" | "quote">(l?.pricing_type ?? "fixed");
  const [urgent, setUrgent] = useState(l ? l.urgent_available === 1 : false);
  const locked = l?.status === "suspended";
  const duration = l?.duration_minutes ?? 60;
  const minMinutes = l?.min_minutes ?? 60;
  const durations = DURATIONS.includes(duration) ? DURATIONS : [...DURATIONS, duration].sort((a, b) => a - b);
  const minimums = MIN_HOURS.includes(minMinutes) ? MIN_HOURS : [...MIN_HOURS, minMinutes].sort((a, b) => a - b);
  const currentCategory = l && d.categories.some((c) => c.id === l.category_id) ? l.category_id : "";

  return (
    <Panel title={l ? "Listing details" : "Describe your service"}>
      <ActionForm<{ id: string }> action="listing.save" extra={{ id: l?.id ?? "" }} submit={l ? "Save changes" : "Save draft"} disabled={locked || d.categories.length === 0}
        footer={<Link className="btn btn-ghost" to="/provider/listings">{l ? "Back to listings" : "Cancel"}</Link>}
        onDone={(res) => {
          if (l) toast("Listing saved.");
          else {
            toast("Saved as a draft. Publish it when you're ready.");
            navigate(`/provider/listings/${res.id}`);
          }
        }}>
        <SelectField label="Category" name="category_id" defaultValue={currentCategory} required hint="Only categories you're currently approved for are listed.">
          <option value="" disabled>Choose a category</option>
          {d.categories.map((c) => <option key={c.id} value={c.id}>{c.parent_name ? `${c.parent_name} › ${c.name}` : c.name}</option>)}
        </SelectField>
        <Field label="Title" name="title" maxLength={100} required defaultValue={l?.title ?? ""} placeholder="e.g. Tap repair or replacement" />
        <TextareaField label="Description" name="description" maxLength={3000} required defaultValue={l?.description ?? ""} hint="What's included, what isn't, and anything the customer should have ready." />

        <fieldset>
          <legend>How do you charge?</legend>
          <div className="choices">
            <Choice name="pricing_type" value="fixed" title="Fixed price" checked={pricing === "fixed"} onChange={() => setPricing("fixed")}>One price for the whole job</Choice>
            <Choice name="pricing_type" value="hourly" title="Hourly rate" checked={pricing === "hourly"} onChange={() => setPricing("hourly")}>The customer books a number of hours</Choice>
            <Choice name="pricing_type" value="quote" title="Quote" checked={pricing === "quote"} onChange={() => setPricing("quote")}>You price each request before it's accepted</Choice>
          </div>
        </fieldset>
        {pricing !== "quote" && (
          <div className="fields-2">
            <MoneyField label={pricing === "hourly" ? "Hourly rate" : "Price"} name="price_gbp" required defaultValue={penceToInput(l?.price_pence)} />
            {pricing === "hourly" && (
              <SelectField label="Minimum booking" name="min_hours" defaultValue={String(minMinutes / 60)}>
                {minimums.map((m) => <option key={m} value={String(m / 60)}>{durationLabel(m)}</option>)}
              </SelectField>
            )}
          </div>
        )}
        {pricing === "hourly"
          ? <input type="hidden" name="duration_minutes" value={duration} />
          : (
            <SelectField label="Typical duration" name="duration_minutes" defaultValue={String(duration)} hint="The time reserved in your calendar for each booking of this service.">
              {durations.map((m) => <option key={m} value={String(m)}>{durationLabel(m)}</option>)}
            </SelectField>
          )}
        <p className="small muted">
          The price here is what the customer pays you for the work. SoConvenient keeps a flat 10% commission from what the customer pays{d.tipsEnabled ? "; any tip is yours in full" : ""}.
        </p>

        <fieldset className="stack stack-s">
          <legend>Urgent work</legend>
          <Check name="urgent_available" checked={urgent} onChange={(e) => setUrgent(e.currentTarget.checked)}>I take urgent requests for this service</Check>
          {urgent && pricing !== "quote" && (
            <MoneyField label={pricing === "hourly" ? "Urgent hourly rate" : "Urgent price"} name="urgent_price_gbp" defaultValue={penceToInput(l?.urgent_price_pence)}
              hint="Optional. Charged instead of your normal price when a customer books this as urgent. Leave blank to keep your normal price." />
          )}
        </fieldset>

        <fieldset className="stack stack-s">
          <legend>How can customers book this?</legend>
          <Check name="allow_manual" defaultChecked={l ? l.allow_manual === 1 : true}>Customers can choose me directly from this listing</Check>
          <Check name="allow_auto" defaultChecked={l ? l.allow_auto === 1 : true}>Include this listing in automatic matching</Check>
        </fieldset>

        <div className="field">
          <span className="label">Photo</span>
          {l?.image_key && (
            <div className="row">
              <div className="thumb thumb-m"><img src={fileUrl(l.image_key)} alt="Current listing photo" /></div>
              {!locked && (
                <ActionButton action="listing.photo.remove" body={{ id: l.id }} className="btn btn-ghost btn-s" title="Remove photo" confirmLabel="Remove photo"
                  confirm="The photo is taken off this listing. Changes you haven't saved in the form are lost." success="Photo removed.">Remove photo</ActionButton>
              )}
            </div>
          )}
          <Uploader name="image_key" purpose="listing" label={l?.image_key ? "Replace the photo" : "Add a photo"} hint="Optional. Use your own photo of your work — JPEG, PNG or WebP, up to 8 MB." />
          <FieldError name="image_key" />
        </div>
      </ActionForm>
    </Panel>
  );
}
