import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { adminCategories } from "~/.server/admin";
import { param, q, staffCtx } from "~/.server/load";
import { CategoryIcon, Icon, type IconName } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, ActionForm, Badge, Check, DialogButton, Empty, Field, FilterTabs, PageHead, Panel, SelectField, TextareaField } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "taxonomy");
  const url = new URL(args.request.url);
  const kind: "service" | "retail" = param(url, "kind") === "retail" ? "retail" : "service";
  const all = await q(adminCategories(ctx));
  return { kind, categories: all.filter((c) => c.kind === kind) };
}

export const meta = () => pageTitle("Categories");

type Category = ReturnType<typeof useLoaderData<typeof loader>>["categories"][number];

// Glyphs from the SoConvenient icon set that suit a category.
const ICONS: IconName[] = ["tag", "wrench", "home", "sparkle", "basket", "bag", "shirt", "box", "van", "car", "scissors", "leaf", "paw", "laptop", "briefcase", "book", "spark", "heart", "building", "hand", "cup", "bolt", "recycle", "shield", "droplet", "sofa", "store"];

function CategoryForm({ kind, category, parentId, parents, hasChildren, close }: { kind: "service" | "retail"; category?: Category; parentId?: string | null; parents: Category[]; hasChildren?: boolean; close: () => void }) {
  const service = kind === "service";
  const c = category;
  const parent = c ? c.parent_id : parentId ?? null;
  // Retail categories only organise the catalogue: the booking and eligibility flags apply to services, so they are kept as stored.
  const kept = service ? {} : { regulated: c ? c.regulated === 1 : false, required_checks: c?.required_checks ?? null, bookings_enabled: c ? c.bookings_enabled === 1 : true };
  const icons = c?.icon && !ICONS.includes(c.icon as IconName) ? [...ICONS, c.icon] : ICONS;
  return (
    <ActionForm action="admin.category.save" extra={{ id: c?.id ?? null, kind, ...kept }} onDone={close} success={c ? "Category saved" : "Category created"} submit={c ? "Save category" : "Create category"}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
          {c && (
            <span style={{ marginLeft: "auto" }}>
              <ActionButton action="admin.category.delete" body={{ id: c.id }} className="btn btn-danger" title={`Delete ${c.name}`} confirmLabel="Delete category"
                confirm="This can't be undone. A category that is in use can't be deleted; hide it instead." success="Category deleted" onDone={close}>Delete</ActionButton>
            </span>
          )}
        </>
      )}>
      <Field label="Name" name="name" defaultValue={c?.name ?? ""} required maxLength={80} />
      <TextareaField label="Description" name="description" defaultValue={c?.description ?? ""} maxLength={500} hint="Optional short description of what the category covers." />
      <div className="fields-2">
        {hasChildren ? <input type="hidden" name="parent_id" value="" /> : (
          <SelectField label="Parent category" name="parent_id" defaultValue={parent ?? ""} hint="Leave as top level, or place under one top-level category.">
            <option value="">None (top level)</option>
            {parents.filter((x) => x.id !== c?.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </SelectField>
        )}
        <SelectField label="Icon" name="icon" defaultValue={c?.icon ?? ""}>
          <option value="">Default</option>
          {icons.map((i) => <option key={i} value={i}>{i.charAt(0).toUpperCase() + i.slice(1)}</option>)}
        </SelectField>
      </div>
      <Check name="active" defaultChecked={c ? c.active === 1 : true}>
        <b>Visible to customers</b><br /><span className="small muted">Turn off to hide the category from browsing without deleting it. Existing records keep their reference.</span>
      </Check>
      {service && (
        <>
          <Check name="bookings_enabled" defaultChecked={c ? c.bookings_enabled === 1 : true}>
            <b>Bookings enabled</b><br /><span className="small muted">When off, customers can't book services in this category{parent ? "" : " or its subcategories"}.</span>
          </Check>
          <Check name="regulated" defaultChecked={c ? c.regulated === 1 : false}>
            <b>Regulated</b><br /><span className="small muted">Providers need individual approval, with a note of the evidence reviewed and its expiry date.</span>
          </Check>
          <TextareaField label="Required eligibility checks" name="required_checks" defaultValue={c?.required_checks ?? ""} maxLength={500}
            hint="The evidence staff must review before approving a provider. Required before bookings can be enabled for a regulated category." />
        </>
      )}
    </ActionForm>
  );
}

function Row({ c, kind, parents, siblings, index, childCount = 0, sub }: { c: Category; kind: "service" | "retail"; parents: Category[]; siblings: number; index: number; childCount?: number; sub?: boolean }) {
  const used = kind === "service" ? `${c.listings} ${c.listings === 1 ? "listing" : "listings"}` : `${c.products} ${c.products === 1 ? "product" : "products"}`;
  return (
    <div className={sub ? "catrow sub" : "catrow"}>
      <div className="row row-s nowrap-row">
        <ActionButton action="admin.category.move" body={{ id: c.id, direction: "up" }} className="btn btn-ghost btn-icon" disabled={index === 0}>
          <Icon name="arrow-up" size={16} /><span className="sr-only">Move {c.name} up</span>
        </ActionButton>
        <ActionButton action="admin.category.move" body={{ id: c.id, direction: "down" }} className="btn btn-ghost btn-icon" disabled={index === siblings - 1}>
          <Icon name="arrow-down" size={16} /><span className="sr-only">Move {c.name} down</span>
        </ActionButton>
      </div>
      <div className="row nowrap-row" style={{ minWidth: 0 }}>
        {!sub && <span className="muted" style={{ flex: "none" }}><CategoryIcon name={c.icon} size={20} /></span>}
        <div className="grow stack" style={{ gap: 2 }}>
          <div className="row row-s">
            <span className={sub ? undefined : "strong"}>{c.name}</span>
            {c.active !== 1 && <Badge tone="red">Hidden</Badge>}
            {kind === "service" && c.bookings_enabled !== 1 && <Badge tone="yellow">Bookings off</Badge>}
          </div>
          <div className="tiny muted">{used}{!sub ? ` · ${childCount} ${childCount === 1 ? "subcategory" : "subcategories"}` : ""}{kind === "service" && c.regulated === 1 ? " · regulated" : ""}</div>
          {kind === "service" && c.required_checks && <div className="small soft">Checks: {c.required_checks}</div>}
          {kind === "service" && c.regulated === 1 && !c.required_checks && <div className="form-error">No eligibility checks written yet.</div>}
        </div>
      </div>
      <div className="row row-s">
        {!sub && (
          <DialogButton label={<><Icon name="plus" size={16} /><span className="wide-only">Subcategory</span></>} className="btn btn-ghost btn-s" title={`New subcategory of ${c.name}`}>
            {(close) => <CategoryForm kind={kind} parentId={c.id} parents={parents} close={close} />}
          </DialogButton>
        )}
        <DialogButton label="Edit" className="btn btn-secondary btn-s" title={`Edit ${c.name}`}>
          {(close) => <CategoryForm kind={kind} category={c} parents={parents} hasChildren={childCount > 0} close={close} />}
        </DialogButton>
      </div>
    </div>
  );
}

export default function AdminCategories() {
  const { kind, categories } = useLoaderData<typeof loader>();
  const tops = categories.filter((c) => c.parent_id == null);
  const childrenOf = (id: string) => categories.filter((c) => c.parent_id === id);
  return (
    <div className="stack stack-l">
      <PageHead title="Categories" sub="Changes take effect straight away."
        actions={(
          <DialogButton label={<><Icon name="plus" size={18} />New category</>} className="btn" title={kind === "service" ? "New service category" : "New retail category"}>
            {(close) => <CategoryForm kind={kind} parents={tops} close={close} />}
          </DialogButton>
        )} />
      <FilterTabs param="kind" options={[{ value: "", label: "Services" }, { value: "retail", label: "Retail" }]} />
      {kind === "service" && <p className="small muted">A regulated category takes bookings only when its eligibility checks are written down and bookings are enabled. Providers are approved for it individually on their application.</p>}
      {tops.length === 0 ? (
        <Empty title={kind === "service" ? "No service categories" : "No retail categories"} />
      ) : (
        <div className="stack">
          {tops.map((t, i) => {
            const kids = childrenOf(t.id);
            return (
              <Panel key={t.id} flush>
                <div className="rows">
                  <Row c={t} kind={kind} parents={tops} siblings={tops.length} index={i} childCount={kids.length} />
                  {kids.map((k, j) => <Row key={k.id} c={k} kind={kind} parents={tops} siblings={kids.length} index={j} sub />)}
                </div>
              </Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}
