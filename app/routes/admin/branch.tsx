import { useState } from "react";
import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { CSV_COLUMNS, adminBranchProducts, type importProducts } from "~/.server/retail";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Badge, Empty, FilterTabs, Notice, PageHead, Pager, Panel, SearchForm, StatusBadge, useAction } from "~/components/ui";
import { fileUrl, fmtDate, gbp } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "catalogue");
  const url = new URL(args.request.url);
  const filter = { q: param(url, "q"), status: param(url, "status") };
  const data = await q(adminBranchProducts(ctx, args.params.id!, { ...filter, page: pageParam(url) }));
  return { ...data, filtered: Boolean(filter.q || filter.status), columns: [...CSV_COLUMNS] as string[] };
}

export const meta = () => pageTitle("Branch products");

type BranchProducts = Awaited<ReturnType<typeof adminBranchProducts>>;
type Product = BranchProducts["items"][number];
type ImportSummary = Awaited<ReturnType<typeof importProducts>>;

const KIND: Record<string, string> = { grocery: "Grocery", general: "General retail" };
const MAX_CSV_CHARS = 600_000; // the server's limit for one import

export default function AdminBranch() {
  const d = useLoaderData<typeof loader>();
  const b = d.branch;
  const newHref = `/admin/catalogue/product/new?branch=${b.id}`;
  return (
    <div className="stack stack-l theme-shop">
      <PageHead back="/admin/catalogue" backLabel="Stores and catalogue" eyebrow={`${b.retailer_name} · ${KIND[b.kind] ?? b.kind}`} title={b.name} sub={`${b.address}, ${b.postcode}`}
        actions={<>
          <Badge tone={b.published ? "green" : "plain"}>{b.published ? "Published" : "Not published"}</Badge>
          <Badge tone={b.checkout_enabled ? "green" : "plain"}>{b.checkout_enabled ? "Ordering open" : "Ordering closed"}</Badge>
          <Link className="btn btn-ghost btn-s" to={`/admin/catalogue?branch=${b.id}`}>Edit branch</Link>
        </>} />

      <div className="row between">
        <FilterTabs param="status" keep={["q"]} options={[{ value: "", label: "Current" }, { value: "draft", label: "Drafts" }, { value: "published", label: "Published" }, { value: "archived", label: "Archived" }]} />
        <div className="row row-s">
          <a className="btn btn-secondary btn-s" href={`/api/export/products/${b.id}.csv`} download><Icon name="download" size={16} />Export CSV</a>
          <Link className="btn btn-s" to={newHref}><Icon name="plus" size={16} />Add product</Link>
        </div>
      </div>
      <SearchForm placeholder="Search by product or brand" keep={["status"]} />

      {d.items.length === 0 ? (
        d.filtered || d.page > 1
          ? <Empty icon="search" title="No products match">Try a different search or status.</Empty>
          : <Empty icon="tag" title="No products in this branch yet" action={<Link className="btn" to={newHref}>Add the first product</Link>}>Add products one at a time, or import a CSV below. Only products with a recorded price source and date can be published.</Empty>
      ) : (
        <Panel flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Product</th><th>Category</th><th className="right">Shelf price</th><th className="right">Customer price</th><th>Price checked</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {d.items.map((p) => <ProductRow key={p.id} p={p} />)}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <Pager page={d.page} hasMore={d.hasMore} />

      <ImportPanel branchId={b.id} columns={d.columns} />
    </div>
  );
}

function ProductRow({ p }: { p: Product }) {
  const from = p.variants > 1 ? "from " : "";
  return (
    <tr>
      <td>
        <div className="row row-s nowrap-row">
          <span className="thumb thumb-s" style={{ width: 44 }}>{p.image_key ? <img src={fileUrl(p.image_key)} alt="" loading="lazy" /> : <Icon name="bag" size={18} />}</span>
          <span style={{ minWidth: 150 }}>
            <Link to={`/admin/catalogue/product/${p.id}`}>{p.name}</Link>
            <span className="small muted" style={{ display: "block" }}>{[p.brand, p.variants === 0 ? "No active variants" : `${p.variants} ${p.variants === 1 ? "variant" : "variants"}`].filter(Boolean).join(" · ")}</span>
          </span>
        </div>
      </td>
      <td className="soft">{p.category ?? <span className="muted">None</span>}</td>
      <td className="right num nowrap">{p.from_cost == null ? <span className="muted">—</span> : `${from}${gbp(p.from_cost)}`}</td>
      <td className="right num nowrap strong">{p.from_price == null ? <span className="muted">—</span> : `${from}${gbp(p.from_price)}`}</td>
      <td className="small">
        {p.checked_at ? fmtDate(p.checked_at) : <span className="muted">Not recorded</span>}
        <span className="muted" style={{ display: "block", maxWidth: 220, overflowWrap: "anywhere" }}>{p.source ?? "No source recorded"}</span>
      </td>
      <td>
        <div className="row row-s">
          <StatusBadge status={p.status} />
          {p.age_restricted === 1 && <Badge tone="red">Age-restricted</Badge>}
          {p.orderable === 0 && <Badge tone="yellow">Browse only</Badge>}
        </div>
      </td>
      <td className="right">
        <div className="row row-s nowrap-row" style={{ justifyContent: "flex-end" }}>
          {p.status === "draft" && <ActionButton action="admin.product.status" body={{ id: p.id, status: "published" }} className="btn btn-s" success="Product published.">Publish</ActionButton>}
          {p.status === "published" && <ActionButton action="admin.product.status" body={{ id: p.id, status: "draft" }} className="btn btn-secondary btn-s" success="Product moved back to draft.">Unpublish</ActionButton>}
          {p.status === "archived"
            ? <ActionButton action="admin.product.status" body={{ id: p.id, status: "draft" }} className="btn btn-secondary btn-s" success="Product restored as a draft.">Restore as draft</ActionButton>
            : <ActionButton action="admin.product.status" body={{ id: p.id, status: "archived" }} className="btn btn-ghost btn-s" title={`Archive ${p.name}?`} confirm="Archived products are hidden from customers and from this list. Past orders keep their record of it, and you can restore it later." confirmLabel="Archive" success="Product archived.">Archive</ActionButton>}
        </div>
      </td>
    </tr>
  );
}

// CSV import: a dry run on the server first, then the same file is committed --------------------------------
function ImportPanel({ branchId, columns }: { branchId: string; columns: string[] }) {
  const { run, busy, error, clearError } = useAction();
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [preview, setPreview] = useState<ImportSummary | null>(null);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function pick(chosen: File | undefined) {
    if (!chosen) return;
    setFile(null);
    setPreview(null);
    setResult(null);
    setProblem(null);
    clearError();
    let csv: string;
    try {
      csv = await chosen.text();
    } catch {
      setProblem("That file couldn't be read. Choose it again.");
      return;
    }
    if (!csv.trim()) return setProblem("That file is empty.");
    if (csv.length > MAX_CSV_CHARS) return setProblem("The file is too large. Import at most about 2,000 rows at a time.");
    setFile({ name: chosen.name, csv });
    const summary = await run<ImportSummary>("admin.product.import", { branch_id: branchId, csv, commit: false }, { quiet: true, revalidate: false });
    if (summary) setPreview(summary);
  }

  async function commit() {
    if (!file) return;
    const summary = await run<ImportSummary>("admin.product.import", { branch_id: branchId, csv: file.csv, commit: true }, { quiet: true });
    if (!summary) return;
    setResult(summary);
    setPreview(null);
    setFile(null);
  }

  return (
    <Panel title="Import products from CSV">
      <div className="stack">
        <div className="small soft stack stack-s">
          <p>Columns: <span className="num">{columns.join(", ")}</span>.</p>
          <p className="muted">
            Name, price, source and checked are required. Price is the shelf price in pounds; checked is the date it was verified, as YYYY-MM-DD. Rows that share a brand and name become variants of one product.
            Availability is unknown, in_stock or out_of_stock. New products arrive as drafts for you to review and publish; products that already exist here are updated. The exported file uses the same columns.
          </p>
        </div>
        <label className="dropzone">
          <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => { void pick(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
          {busy ? <span className="spinner" /> : <Icon name="upload" />}
          <span><b>{busy ? "Working…" : file ? "Choose a different file" : "Choose a CSV file"}</b><br /><span className="small muted">{file ? file.name : "Nothing is saved until you have reviewed the check below."}</span></span>
        </label>
        {problem && <p className="form-error" role="alert">{problem}</p>}
        {error && <p className="form-error" role="alert">{error.message}</p>}

        {preview && file && (
          <div className="card card-flat stack">
            <div className="row between">
              <b>Check of {file.name}</b>
              <Badge tone={preview.errorCount ? "yellow" : "green"}>{preview.errorCount ? `${preview.errorCount} ${preview.errorCount === 1 ? "row has" : "rows have"} problems` : "No problems found"}</Badge>
            </div>
            <dl className="dl">
              <dt>Rows read</dt><dd className="num">{preview.rows}</dd>
              <dt>Rows ready to import</dt><dd className="num">{preview.validRows}</dd>
              <dt>Products they make up</dt><dd className="num">{preview.products}</dd>
              <dt>Rows that will be skipped</dt><dd className="num">{preview.errorCount}</dd>
            </dl>
            <ImportErrors summary={preview} />
            <div className="row">
              <button type="button" className="btn" disabled={busy || preview.validRows === 0} onClick={commit}>{busy && <span className="spinner" />}Import {preview.validRows} {preview.validRows === 1 ? "row" : "rows"}</button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setFile(null); setPreview(null); }}>Discard</button>
              {preview.validRows === 0 && <span className="small muted">Fix the file and choose it again.</span>}
            </div>
          </div>
        )}

        {result && (
          result.committed ? (
            <Notice tone="ok">
              Import complete: {result.created} {result.created === 1 ? "product" : "products"} created as drafts and {result.updated} existing {result.updated === 1 ? "product" : "products"} updated, from {result.validRows} {result.validRows === 1 ? "row" : "rows"}.
              {result.errorCount > 0 && ` ${result.errorCount} ${result.errorCount === 1 ? "row was" : "rows were"} skipped.`}
              <ImportErrors summary={result} />
            </Notice>
          ) : (
            <Notice tone="warn">Nothing was imported — no row in the file was valid.<ImportErrors summary={result} /></Notice>
          )
        )}
      </div>
    </Panel>
  );
}

function ImportErrors({ summary }: { summary: ImportSummary }) {
  if (!summary.errors.length) return null;
  return (
    <div className="stack stack-s" style={{ marginTop: 8 }}>
      <div className="table-wrap" style={{ maxHeight: 320, overflowY: "auto", background: "var(--surface)", border: "1px solid var(--line)", borderRadius: "var(--r-sm)" }}>
        <table className="table">
          <thead><tr><th>Line</th><th>Problem</th></tr></thead>
          <tbody>
            {summary.errors.map((e) => <tr key={`${e.line}:${e.message}`}><td className="num">{e.line}</td><td>{e.message}</td></tr>)}
          </tbody>
        </table>
      </div>
      {summary.errorCount > summary.errors.length && <p className="small muted">Showing the first {summary.errors.length} of {summary.errorCount} problems.</p>}
    </div>
  );
}
