import { Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { financeExceptions, listLedger } from "~/.server/admin";
import { pageParam, param, q, staffCtx } from "~/.server/load";
import { Icon } from "~/components/icons";
import { pageTitle } from "~/components/shell";
import { ActionButton, Empty, FilterTabs, Notice, PageHead, Pager, Panel, SearchForm, Stat, StatusBadge, toast } from "~/components/ui";
import { fmtShort, gbp, label } from "~/shared/format";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await staffCtx(args, "finance");
  const url = new URL(args.request.url);
  const filter = { type: param(url, "type"), q: param(url, "q") };
  const [ledger, exceptions] = await Promise.all([q(listLedger(ctx, { ...filter, page: pageParam(url) })), q(financeExceptions(ctx))]);
  return { ledger, exceptions, filtered: Boolean(filter.type || filter.q) };
}

export const meta = () => pageTitle("Finance");

type Ledger = Awaited<ReturnType<typeof listLedger>>;
type Exceptions = Awaited<ReturnType<typeof financeExceptions>>;
interface TransferResult { status?: "transferred" | "blocked" | "skipped"; reason?: string }

const LEDGER_TYPES: Record<string, string> = {
  payment: "Customer payment", refund: "Refund", commission: "Commission", transfer: "Provider transfer", transfer_reversal: "Transfer reversal",
  retail_margin: "Retail markup", retail_fee: "Shopping and delivery fee", receipt_cost: "Till receipt cost", driver_fee: "Driver fee", dispute: "Card dispute",
};
const ALERTS: Record<string, string> = {
  "payment.mismatch": "Payment didn't match the amount expected", "refund.incomplete": "Refund not completed in full", "refund.failed": "Refund failed at Stripe",
  "booking.refund_failed": "Staff refund on a booking not completed", "order.refund_failed": "Staff refund on an order not completed",
  "transfer.reversal_failed": "Transfer reversal failed", "payment.dispute_opened": "Card dispute opened",
};
const EARNING_TYPES: Record<string, string> = { fee: "Delivery fee", reimbursement: "Receipt reimbursement" };
/** Audit metadata fields that hold integer pence. */
const PENCE_KEYS = new Set(["requested", "refunded", "share", "amount", "expected", "received"]);
const EARNINGS_CAP = 200; // the server lists at most this many entries

const recordHref = (type: string | null, id: string | null) => (id && type === "booking" ? `/admin/bookings/${id}` : id && type === "order" ? `/admin/orders/${id}` : null);

function RecordLink({ type, id, text }: { type: string | null; id: string | null; text?: string | null }) {
  const href = recordHref(type, id);
  const shown = text ?? (type ? `Open ${type}` : "—");
  return href ? <Link to={href}>{shown}</Link> : <span className="muted">{type ? label(type) : "—"}</span>;
}

export default function AdminFinance() {
  const d = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const view = sp.get("view") ?? "";
  return (
    <div className="stack stack-l">
      <PageHead title="Finance" sub="The ledger of every recorded money movement, payment exceptions and driver earnings. Figures come from stored records only."
        actions={<a className="btn btn-secondary" href="/api/export/ledger.csv" download><Icon name="download" size={18} />Export ledger CSV</a>} />
      <FilterTabs param="view" options={[{ value: "", label: "Ledger" }, { value: "exceptions", label: "Exceptions" }, { value: "drivers", label: "Driver earnings" }]} />
      {view === "exceptions" ? <ExceptionsView x={d.exceptions} />
        : view === "drivers" ? <DriverEarnings x={d.exceptions} />
        : <LedgerView ledger={d.ledger} filtered={d.filtered} />}
    </div>
  );
}

// Ledger ----------------------------------------------------------------------------------------------
function LedgerView({ ledger, filtered }: { ledger: Ledger; filtered: boolean }) {
  return (
    <>
      <div className="stack">
        <FilterTabs param="type" keep={["q"]} options={[{ value: "", label: "All entries" }, ...Object.entries(LEDGER_TYPES).map(([value, text]) => ({ value, label: text }))]} />
        <SearchForm placeholder="Search by reference or Stripe ID" keep={["type"]} />
      </div>
      {ledger.items.length === 0 ? (
        filtered || ledger.page > 1
          ? <Empty icon="search" title="No ledger entries match">Try a different type or search.</Empty>
          : <Empty icon="wallet" title="The ledger is empty">Entries are written when a payment, refund, transfer or delivery is actually recorded. Nothing has been yet.</Empty>
      ) : (
        <Panel flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Recorded</th><th>Type</th><th>Booking or order</th><th className="right">Amount</th><th>Stripe ID</th><th>Note</th></tr></thead>
              <tbody>
                {ledger.items.map((l) => (
                  <tr key={l.id}>
                    <td className="nowrap num">{fmtShort(l.created_at)}</td>
                    <td className="nowrap">{LEDGER_TYPES[l.type] ?? label(l.type)}</td>
                    <td className="nowrap"><RecordLink type={l.entity_type} id={l.entity_id} text={l.ref} /></td>
                    <td className="right num nowrap strong">{gbp(l.amount_pence)}</td>
                    <td className="tiny num" style={{ overflowWrap: "anywhere", minWidth: 140 }}>{l.stripe_id ?? <span className="muted">—</span>}</td>
                    <td className="small soft" style={{ minWidth: 160 }}>{l.note ?? <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <Pager page={ledger.page} hasMore={ledger.hasMore} />
      <p className="small muted">Money received is positive; refunds, transfers to providers and costs are negative. The export contains every entry, not only this page.</p>
    </>
  );
}

// Exceptions --------------------------------------------------------------------------------------------
function metaText(meta: string | null): string {
  if (!meta) return "";
  try {
    const parsed: unknown = JSON.parse(meta);
    if (!parsed || typeof parsed !== "object") return "";
    return Object.entries(parsed as Record<string, unknown>)
      .map(([k, v]) => `${label(k)}: ${PENCE_KEYS.has(k) && typeof v === "number" ? gbp(v) : String(v)}`)
      .join(" · ");
  } catch {
    return "";
  }
}

function ExceptionsView({ x }: { x: Exceptions }) {
  return (
    <>
      <Panel title={`Provider transfers on hold · ${x.transfers.length}`} flush>
        {x.transfers.length === 0 ? (
          <div className="panel-body"><p className="small muted">No provider transfer is on hold.</p></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Booking</th><th>Provider</th><th className="right">Amount</th><th>What's holding it</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {x.transfers.map((t) => (
                  <tr key={t.id}>
                    <td className="nowrap"><Link to={`/admin/bookings/${t.id}`}>{t.ref}</Link></td>
                    <td>{t.provider}</td>
                    <td className="right num nowrap">{t.amount_pence == null ? <span className="muted">Not attempted</span> : gbp(t.amount_pence)}</td>
                    <td className="small soft" style={{ minWidth: 200 }}>{t.error ?? <span className="muted">No Stripe error is stored. Retry to see the current reason.</span>}</td>
                    <td className="right">
                      <ActionButton<TransferResult> action="admin.booking.retryTransfer" body={{ booking_id: t.id }} className="btn btn-secondary btn-s"
                        onDone={(r) => {
                          if (r.status === "transferred") toast(`Transfer for ${t.ref} sent to the provider's Stripe account.`);
                          else if (r.status === "blocked") toast(`Still on hold: ${r.reason ?? "no reason was given."}`, true);
                          else toast(`No transfer was made: ${r.reason ?? "nothing was due."}`);
                        }}>Retry</ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title={`Failed refunds · ${x.refunds.length}`} flush>
        {x.refunds.length === 0 ? (
          <div className="panel-body"><p className="small muted">No refund has failed.</p></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Requested</th><th>Record</th><th className="right">Amount</th><th>Reason given</th><th>Error</th></tr></thead>
              <tbody>
                {x.refunds.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap num">{fmtShort(r.created_at)}</td>
                    <td className="nowrap"><RecordLink type={r.entity_type} id={r.entity_id} /></td>
                    <td className="right num nowrap">{gbp(r.amount_pence)}</td>
                    <td className="small soft" style={{ minWidth: 160 }}>{r.reason}</td>
                    <td className="small" style={{ minWidth: 180 }}>{r.error ?? <span className="muted">Not recorded</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="panel-body" style={{ borderTop: "1px solid var(--line)" }}>
          <p className="small muted">A failed refund returned no money to the customer. Check the payment in Stripe, then issue the refund again from the booking or order. The 50 most recent are listed.</p>
        </div>
      </Panel>

      <Panel title={`Payment alerts · ${x.alerts.length}`} flush>
        {x.alerts.length === 0 ? (
          <div className="panel-body"><p className="small muted">The payment system has not recorded any alerts.</p></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Recorded</th><th>Alert</th><th>Record</th><th>Details</th></tr></thead>
              <tbody>
                {x.alerts.map((a, i) => {
                  const details = metaText(a.meta);
                  return (
                    <tr key={`${a.created_at}:${a.action}:${a.entity_id ?? ""}:${i}`}>
                      <td className="nowrap num">{fmtShort(a.created_at)}</td>
                      <td className="strong" style={{ minWidth: 180 }}>{ALERTS[a.action] ?? a.action}</td>
                      <td className="nowrap"><RecordLink type={a.entity_type} id={a.entity_id} /></td>
                      <td className="small soft" style={{ minWidth: 220 }}>{a.reason ?? ""}{details && <span className="muted num" style={{ display: "block" }}>{details}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="panel-body" style={{ borderTop: "1px solid var(--line)" }}>
          <p className="small muted">The 50 most recent alerts. They are a permanent record and stay listed after the underlying problem has been dealt with.</p>
        </div>
      </Panel>
    </>
  );
}

// Driver earnings -----------------------------------------------------------------------------------------
function DriverEarnings({ x }: { x: Exceptions }) {
  const owed = x.earnings.filter((e) => e.status === "recorded");
  const sum = (rows: Exceptions["earnings"]) => rows.reduce((total, e) => total + e.amount_pence, 0);
  return (
    <>
      {!x.settlementEnabled && (
        <Notice tone="warn">Recording driver settlements is switched off. It can be enabled in Settings once driver compensation has been decided and the driver fee is set.</Notice>
      )}
      {x.earnings.length === 0 ? (
        <Empty icon="van" title="No driver earnings recorded">Entries are created when an approved driver delivers an order: a reimbursement for the till receipt they paid, and a delivery fee once one is configured. Orders delivered by SoConvenient staff create none.</Empty>
      ) : (
        <>
          <div className="grid cols-3">
            <Stat value={gbp(sum(owed))} label={`Awaiting settlement · ${owed.length} ${owed.length === 1 ? "entry" : "entries"}`} alert={owed.length > 0} />
            <Stat value={gbp(sum(x.earnings) - sum(owed))} label="Recorded as settled" />
          </div>
          {x.earnings.length >= EARNINGS_CAP && <p className="small muted">Only the {EARNINGS_CAP} most relevant entries are listed, so these totals cover the entries shown, not all history.</p>}
          <Panel flush>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Recorded</th><th>Driver</th><th>Order</th><th>For</th><th className="right">Amount</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {x.earnings.map((e) => (
                    <tr key={e.id}>
                      <td className="nowrap num">{fmtShort(e.created_at)}</td>
                      <td>{e.driver}</td>
                      <td className="nowrap"><Link to={`/admin/orders?q=${encodeURIComponent(e.ref)}`}>{e.ref}</Link></td>
                      <td className="nowrap">{EARNING_TYPES[e.type] ?? label(e.type)}</td>
                      <td className="right num nowrap strong">{gbp(e.amount_pence)}</td>
                      <td>
                        <StatusBadge status={e.status === "recorded" ? "owed" : e.status} labels={{ owed: "Awaiting settlement" }} />
                        {e.settlement_ref && <span className="tiny muted" style={{ display: "block", marginTop: 4, overflowWrap: "anywhere" }}>Ref {e.settlement_ref}</span>}
                      </td>
                      <td className="right">
                        {e.status === "recorded" && x.settlementEnabled && (
                          <ActionButton action="admin.driver.settle" body={{ earning_id: e.id }} className="btn btn-secondary btn-s" title="Record a settlement"
                            confirm={`This records that you have already paid ${e.driver} ${gbp(e.amount_pence)} outside SoConvenient, for example by bank transfer. It does not move any money.`}
                            confirmLabel="Record settlement" success="Settlement recorded."
                            ask={[{ name: "reference", label: "Payment reference", required: true, hint: "The reference on the payment you made, so it can be matched to your bank statement." }]}>Record settlement</ActionButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </>
  );
}
