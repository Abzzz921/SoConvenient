import { useState } from "react";
import { data, useLoaderData, useNavigate, type LoaderFunctionArgs } from "react-router";
import { param, q, staffCtx } from "~/.server/load";
import { listCategories } from "~/.server/providers";
import { adminBranchProducts, adminProduct } from "~/.server/retail";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Check, Field, FieldError, PageHead, Panel, SelectField, StatusBadge, TextareaField, Uploader } from "~/components/ui";
import { fileUrl, gbp, londonParts, parseGbp, penceToInput } from "~/shared/format";
import { GENERAL_HIGH_PERCENT, GENERAL_LOW_PERCENT, GENERAL_TIER_PENCE, GROCERY_MARKUP_PERCENT, unitMarkup, unitPrice, type RetailKind } from "~/shared/pricing";

/** The columns of a product row this editor reads (the server returns the full row untyped). */
interface ProductRecord {
  id: string; branch_id: string; category_id: string | null; name: string; brand: string | null; description: string | null; image_key: string | null;
  source: string | null; checked_at: number | null; age_restricted: number; orderable: number; status: string; updated_at: number;
}

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "catalogue");
  const url = new URL(args.request.url);
  const id = args.params.id!;
  const existing = id === "new" ? null : await q(adminProduct(ctx, id));
  const branchId = existing?.product.branch_id ?? param(url, "branch");
  if (!branchId) throw data({ message: "Not found." }, { status: 404 });
  const [{ branch }, categories] = await Promise.all([q(adminBranchProducts(ctx, branchId, {})), listCategories(ctx.db, "retail", true)]);
  const p = existing ? (existing.product as unknown as ProductRecord) : null;
  return {
    branch: { id: branch.id, name: branch.name, retailer: branch.retailer_name, kind: branch.kind },
    product: p && {
      id: p.id, category_id: p.category_id, name: p.name, brand: p.brand, description: p.description, image_key: p.image_key, source: p.source,
      checked_on: p.checked_at ? new Date(p.checked_at).toISOString().slice(0, 10) : "", age_restricted: p.age_restricted === 1, orderable: p.orderable === 1, status: p.status, updated_at: p.updated_at,
    },
    variants: existing?.variants ?? [],
    categories: categories.map((c) => ({ id: c.id, parent_id: c.parent_id, name: c.name, active: c.active === 1 })),
    today: londonParts(ctx.now).date,
  };
}

export const meta = () => pageTitle("Product");

type Data = Awaited<ReturnType<typeof loader>>;
interface Row { key: string; id: string | null; label: string; unit: string; cost: string; availability: string; active: boolean }

const blankRow = (key: string): Row => ({ key, id: null, label: "", unit: "", cost: "", availability: "unknown", active: true });

export default function AdminProduct() {
  const d = useLoaderData<typeof loader>();
  // Remount after every save so the variant rows pick up the ids the server assigned.
  return <Editor key={d.product ? `${d.product.id}:${d.product.updated_at}` : `new:${d.branch.id}`} d={d} />;
}

function Editor({ d }: { d: Data }) {
  const navigate = useNavigate();
  const p = d.product;
  const kind = d.branch.kind;
  const [rows, setRows] = useState<Row[]>(() =>
    d.variants.length
      ? d.variants.map((v) => ({ key: v.id, id: v.id, label: v.label, unit: v.unit ?? "", cost: penceToInput(v.cost_pence), availability: v.availability, active: v.active === 1 }))
      : [blankRow("first")]);
  const set = (key: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const parents = d.categories.filter((c) => !c.parent_id);
  const orphans = d.categories.filter((c) => c.parent_id && !parents.some((x) => x.id === c.parent_id));
  const back = `/admin/catalogue/branch/${d.branch.id}`;

  return (
    <div className="stack stack-l">
      <PageHead back={back} backLabel={d.branch.name} sub={`${d.branch.retailer} · ${d.branch.name}`} title={p ? p.name : "Add a product"}
        actions={p ? <>
          <StatusBadge status={p.status} />
          {p.status === "archived"
            ? <ActionButton action="admin.product.status" body={{ id: p.id, status: "draft" }} className="btn btn-secondary btn-s" success="Product restored as a draft.">Restore as draft</ActionButton>
            : <ActionButton action="admin.product.status" body={{ id: p.id, status: "archived" }} className="btn btn-ghost btn-s" title={`Archive ${p.name}?`} confirm="Archived products are hidden from customers. Past orders keep their record of it, and you can restore it later." confirmLabel="Archive" success="Product archived.">Archive</ActionButton>}
        </> : undefined} />

      <ActionForm<{ id: string }> action="admin.product.save" extra={{ id: p?.id ?? "", branch_id: d.branch.id }}
        transform={(v) => ({ ...v, variants: rows.map((r) => ({ id: r.id ?? "", label: r.label, unit: r.unit, cost_gbp: r.cost, availability: r.availability, active: r.active })) })}
        submit={p ? "Save product" : "Add product"} success={p ? "Product saved." : "Product added."}
        onDone={(res) => { if (!p) navigate(`/admin/catalogue/product/${res.id}`, { replace: true }); }}>
        <div className="stack stack-l">
          <Panel title="Product">
            <div className="stack">
              <div className="fields-2">
                <Field name="name" label="Product name" required maxLength={120} defaultValue={p?.name} hint="As printed on the product or shelf label." />
                <Field name="brand" label="Brand (optional)" maxLength={80} defaultValue={p?.brand ?? ""} />
              </div>
              <SelectField name="category_id" label="Category" defaultValue={p?.category_id ?? ""} hint={d.categories.length ? undefined : "No retail categories exist yet. They are managed under Categories."}>
                <option value="">No category</option>
                {parents.map((c) => [
                  <option key={c.id} value={c.id}>{c.name}{c.active ? "" : " (inactive)"}</option>,
                  ...d.categories.filter((s) => s.parent_id === c.id).map((s) => <option key={s.id} value={s.id}>{c.name} › {s.name}{s.active ? "" : " (inactive)"}</option>),
                ])}
                {orphans.map((c) => <option key={c.id} value={c.id}>{c.name}{c.active ? "" : " (inactive)"}</option>)}
              </SelectField>
              <TextareaField name="description" label="Description (optional)" maxLength={2000} defaultValue={p?.description ?? ""} hint="Factual details from the packaging. Don't copy the retailer's marketing text." />
            </div>
          </Panel>

          <Panel title="Variants and shelf prices">
            <div className="stack">
              <p className="small muted">
                {kind === "grocery"
                  ? <>Grocery branch: customers pay the shelf price plus {GROCERY_MARKUP_PERCENT}%, rounded to the nearest penny.</>
                  : <>General retail branch: customers pay the shelf price plus {GENERAL_LOW_PERCENT}% on the first {gbp(GENERAL_TIER_PENCE)} of each unit and {GENERAL_HIGH_PERCENT}% on anything above, rounded to the nearest penny.</>}
                {" "}Enter the price actually charged in store; the customer price is worked out for you.
              </p>
              <div className="rows rule">
                {rows.map((r, i) => <VariantRow key={r.key} r={r} index={i} kind={kind} set={set} onRemove={r.id == null && rows.length > 1 ? () => setRows((all) => all.filter((x) => x.key !== r.key)) : undefined} />)}
              </div>
              <FieldError name="variants" />
              <div className="stack stack-s rule" style={{ paddingTop: 16 }}>
                <div><button type="button" className="btn btn-secondary btn-s" disabled={rows.length >= 40} onClick={() => { const key = `new-${Date.now()}-${Math.random().toString(36).slice(2)}`; setRows((all) => [...all, blankRow(key)]); }}><Icon name="plus" size={16} />Add variant</button></div>
                <p className="small muted">One variant per size, weight or colour sold at its own price. Saved variants can't be deleted because orders refer to them — untick "Active" to stop selling one.</p>
              </div>
            </div>
          </Panel>

          <Panel title="Image">
            <div className="stack stack-s">
              {p?.image_key && (
                <div className="row">
                  <div className="thumb thumb-m"><img src={fileUrl(p.image_key)} alt="Saved product image" /></div>
                  <ActionButton action="admin.product.image.remove" body={{ id: p.id }} className="btn btn-ghost btn-s" title="Remove image" confirmLabel="Remove image"
                    confirm="The image is taken off this product straight away. Changes you haven't saved in the form are lost." success="Image removed.">Remove image</ActionButton>
                </div>
              )}
              <Uploader name="image_key" purpose="product" label={p?.image_key ? "Replace the image" : "Add a product image"} />
              <p className="small muted">Use only an image you have the right to use, such as your own photograph. Leave this empty if you have none. A replacement is stored when you save the product.</p>
            </div>
          </Panel>

          <Panel title="Price verification">
            <div className="stack">
              <div className="fields-2">
                <Field name="source" label="Where the price was checked" maxLength={200} defaultValue={p?.source ?? ""} hint="For example the shelf label in this branch or the retailer's own website." />
                <Field name="checked_on" label="Date checked" type="date" max={d.today} defaultValue={p?.checked_on ?? ""} />
              </div>
              <p className="small muted">Both are required before a product can be published, so customers are never shown a price nobody verified.</p>
            </div>
          </Panel>

          <Panel title="Availability to customers">
            <div className="stack">
              <Check name="orderable" defaultChecked={p ? p.orderable : true}>Can be ordered — customers can add it to a basket. Untick to list it for browsing only.</Check>
              <Check name="age_restricted" defaultChecked={p?.age_restricted ?? false}>Age-restricted — this product can't be published or sold until age-verification controls are in place.</Check>
              <Check name="publish" defaultChecked={p?.status === "published"}>Published — show this product to customers in {d.branch.name}</Check>
              {p?.status === "archived" && <p className="small muted">This product is archived. Saving keeps it archived unless you tick "Published".</p>}
              {p?.status === "published" && <p className="small muted">Unticking "Published" and saving moves the product back to draft.</p>}
            </div>
          </Panel>
        </div>
      </ActionForm>
    </div>
  );
}

function VariantRow({ r, index, kind, set, onRemove }: { r: Row; index: number; kind: RetailKind; set: (key: string, patch: Partial<Row>) => void; onRemove?: () => void }) {
  const cost = parseGbp(r.cost);
  const fid = (name: string) => `variant-${r.key}-${name}`;
  return (
    <div className="stack" style={{ padding: "16px 0" }}>
      <div className="row between">
        <div className="row row-s"><b>Variant {index + 1}</b>{r.id == null ? <Badge tone="blue">Not saved yet</Badge> : !r.active && <Badge>Inactive</Badge>}</div>
        {onRemove && <button type="button" className="btn btn-ghost btn-s" onClick={onRemove}><Icon name="trash" size={16} />Remove</button>}
      </div>
      <div className="fields-2">
        <div className="field">
          <label htmlFor={fid("label")}>Label</label>
          <input id={fid("label")} className="input" maxLength={60} value={r.label} onChange={(e) => set(r.key, { label: e.target.value })} aria-describedby={fid("label-h")} />
          <span className="hint" id={fid("label-h")}>The size, weight or colour. Leave blank if the product comes in one form only.</span>
        </div>
        <div className="field">
          <label htmlFor={fid("unit")}>Unit (optional)</label>
          <input id={fid("unit")} className="input" maxLength={40} value={r.unit} onChange={(e) => set(r.key, { unit: e.target.value })} aria-describedby={fid("unit-h")} />
          <span className="hint" id={fid("unit-h")}>How it is sold, such as each, per kg or pack of 6.</span>
        </div>
      </div>
      <div className="fields-2">
        <div className="field">
          <label htmlFor={fid("cost")}>Shelf price</label>
          <div className="input-money"><span aria-hidden="true">£</span><input id={fid("cost")} className="input" inputMode="decimal" autoComplete="off" placeholder="0.00" required value={r.cost} onChange={(e) => set(r.key, { cost: e.target.value })} aria-describedby={fid("cost-h")} /></div>
          <span className="hint" id={fid("cost-h")} aria-live="polite">
            {cost != null
              ? <>Customer pays <b className="num" style={{ color: "var(--ink)" }}>{gbp(unitPrice(cost, kind))}</b> each — shelf price plus {gbp(unitMarkup(cost, kind))} markup.</>
              : r.cost.trim() ? "Enter an amount in pounds and pence, with no other characters." : "Enter the shelf price to see what the customer pays."}
          </span>
        </div>
        <div className="field">
          <label htmlFor={fid("availability")}>Availability</label>
          <select id={fid("availability")} className="select" value={r.availability} onChange={(e) => set(r.key, { availability: e.target.value })} aria-describedby={fid("availability-h")}>
            <option value="unknown">Not known</option>
            <option value="in_stock">In stock</option>
            <option value="out_of_stock">Out of stock</option>
          </select>
          <span className="hint" id={fid("availability-h")}>What staff last saw, not a live stock feed. “Not known” is confirmed in store; “Out of stock” can't be ordered.</span>
        </div>
      </div>
      <label className="check"><input type="checkbox" checked={r.active} onChange={(e) => set(r.key, { active: e.target.checked })} /><span>Active — offer this variant to customers</span></label>
    </div>
  );
}
