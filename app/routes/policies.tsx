import { Link, NavLink, data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listPolicies } from "~/.server/admin";
import { ctxOf } from "~/.server/load";
import { pageTitle } from "~/components/shell";
import { Empty } from "~/components/ui";
import { fmtDate } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const all = await listPolicies(ctx.db);
  const slug = args.params.slug ?? null;
  const current = slug ? all.find((p) => p.slug === slug) : (all.find((p) => p.published) ?? all[0]);
  if (!current) throw data({ message: "Not found." }, { status: 404 });
  return { list: all.map((p) => ({ slug: p.slug, title: p.title, published: p.published })), current, index: !slug };
}

export const meta = ({ data: d }: { data?: { current: { title: string }; index: boolean } }) => pageTitle(d && !d.index ? d.current.title : "Policies");

/** Founder-written plain text: blank lines separate paragraphs, a line starting with "#" is a heading, "-" lines are list items. */
function PolicyBody({ text }: { text: string }) {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return (
    <div className="prose">
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.length === 1 && b.startsWith("#")) return <h2 key={i}>{b.replace(/^#+\s*/, "")}</h2>;
        if (lines.every((l) => /^[-•]\s+/.test(l))) return <ul key={i}>{lines.map((l, j) => <li key={j}>{l.replace(/^[-•]\s+/, "")}</li>)}</ul>;
        return <p key={i} style={{ whiteSpace: "pre-wrap" }}>{b}</p>;
      })}
    </div>
  );
}

export default function Policies() {
  const { list, current } = useLoaderData<typeof loader>();
  return (
    <div className="wrap section-tight" style={{ paddingBottom: 72 }}>
      <div className="stack stack-l">
        <header className="stack stack-s"><span className="eyebrow">Policies</span><h1>{current.title}</h1></header>
        <nav className="tabs" aria-label="Policy documents">
          {list.map((p) => <NavLink key={p.slug} className="tab" to={`/policies/${p.slug}`} aria-current={p.slug === current.slug ? "page" : undefined}>{p.title}</NavLink>)}
        </nav>
        {current.published && current.body ? (
          <article className="stack stack-l">
            {current.updated_at && <p className="small muted">Last updated {fmtDate(current.updated_at)}</p>}
            <PolicyBody text={current.body} />
          </article>
        ) : (
          <Empty icon="file" title="Not published yet" action={<Link className="btn btn-secondary" to="/support">Contact support</Link>}>
            This document hasn't been published yet. Bookings and checkout stay closed until our policies are in place, so nothing can be bought on SoConvenient before you're able to read them.
          </Empty>
        )}
      </div>
    </div>
  );
}
