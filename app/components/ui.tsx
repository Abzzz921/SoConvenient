// Shared interface building blocks. Every mutation goes through `api()` → POST /api/<action>; nothing here fakes a result.
import {
  createContext, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore,
  type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, useRevalidator, useSearchParams } from "react-router";
import { ago, fileUrl, fmtShort, gbp, label as humanise } from "~/shared/format";
import { Icon, type IconName } from "./icons";

// API ------------------------------------------------------------------------------------------------
export interface ApiError { message: string; fields?: Record<string, string> }
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export async function api<T = Record<string, unknown>>(action: string, body: unknown = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`/api/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
    const json = (await res.json()) as { ok?: boolean; data?: T; error?: ApiError };
    if (json?.ok) return { ok: true, data: json.data as T };
    return { ok: false, error: json?.error ?? { message: "Something went wrong. Please try again." } };
  } catch {
    return { ok: false, error: { message: "We couldn't reach SoConvenient. Check your connection and try again." } };
  }
}

// Toasts ---------------------------------------------------------------------------------------------
interface ToastItem { id: number; text: string; error: boolean }
const NO_TOASTS: ToastItem[] = [];
let toasts: ToastItem[] = NO_TOASTS;
let toastSeq = 0;
const toastListeners = new Set<() => void>();
const emitToasts = () => toastListeners.forEach((l) => l());

export function toast(text: string, error = false) {
  const item = { id: ++toastSeq, text, error };
  toasts = [...toasts, item];
  emitToasts();
  setTimeout(() => {
    toasts = toasts.filter((t) => t !== item);
    emitToasts();
  }, error ? 7000 : 3800);
}

export function Toasts() {
  const list = useSyncExternalStore((l) => (toastListeners.add(l), () => void toastListeners.delete(l)), () => toasts, () => NO_TOASTS);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={t.error ? "toast error" : "toast"}>
          <Icon name={t.error ? "alert" : "check"} size={18} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

// Actions --------------------------------------------------------------------------------------------
export interface RunOptions { success?: string; quiet?: boolean; revalidate?: boolean }

/** Run a server action, surface its real outcome, then reload the page's data from the server. */
export function useAction() {
  const revalidator = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(async <T = Record<string, unknown>,>(action: string, body: unknown = {}, opts: RunOptions = {}): Promise<T | null> => {
    setBusy(true);
    setError(null);
    const res = await api<T>(action, body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      if (!opts.quiet) toast(res.error.message, true);
      return null;
    }
    if (opts.success) toast(opts.success);
    if (opts.revalidate !== false) void revalidator.revalidate();
    return res.data ?? ({} as T);
  }, [revalidator]);
  return { run, busy, error, clearError: () => setError(null) };
}

/** Re-read loader data on an interval while the tab is visible. Used for status pages instead of sockets. */
export function useLiveRefresh(ms: number, enabled = true) {
  const revalidator = useRevalidator();
  const ref = useRef(revalidator);
  useEffect(() => { ref.current = revalidator; });
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (document.visibilityState === "visible" && ref.current.state === "idle") void ref.current.revalidate();
    };
    const t = setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [ms, enabled]);
}

// Forms ----------------------------------------------------------------------------------------------
const FormCtx = createContext<{ fields: Record<string, string>; busy: boolean }>({ fields: {}, busy: false });

/** Serialise a form to JSON. Names ending in `[]` collect into arrays; unchecked checkboxes are simply absent. */
export function formToObject(form: HTMLFormElement): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of new FormData(form)) {
    if (typeof v !== "string") continue;
    if (k.endsWith("[]")) ((out[k.slice(0, -2)] ??= []) as string[]).push(v);
    else out[k] = v;
  }
  return out;
}

export interface ActionFormProps<T> {
  action: string;
  /** Values merged over the form's own fields (ids, fixed flags). */
  extra?: Record<string, unknown>;
  /** Reshape the collected values before sending (nested arrays etc.). */
  transform?: (values: Record<string, unknown>) => unknown;
  onDone?: (data: T) => void;
  success?: string;
  /** Submit button label; pass null to render your own <SubmitButton /> inside children. */
  submit?: ReactNode | null;
  submitClass?: string;
  footer?: ReactNode;
  resetOnDone?: boolean;
  className?: string;
  children?: ReactNode;
  disabled?: boolean;
}

export function ActionForm<T = Record<string, unknown>>({ action, extra, transform, onDone, success, submit = "Save", submitClass = "btn", footer, resetOnDone, className, children, disabled }: ActionFormProps<T>) {
  const { run, busy, error } = useAction();
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation(); // a form inside a dialog must not also submit the form that opened it
    const form = e.currentTarget;
    const values = { ...formToObject(form), ...extra };
    const data = await run<T>(action, transform ? transform(values) : values, { quiet: true, success });
    if (data == null) return;
    if (resetOnDone) form.reset();
    onDone?.(data);
  }
  const fields = error?.fields ?? {};
  return (
    <form className={className ? `form ${className}` : "form"} onSubmit={onSubmit}>
      <FormCtx.Provider value={{ fields, busy }}>
        {children}
        {error && <p className="form-error" role="alert">{error.message}{fields.form ? ` ${fields.form}` : ""}</p>}
        {(submit != null || footer) && (
          <div className="row">
            {submit != null && <button className={submitClass} disabled={busy || disabled}>{busy && <span className="spinner" />}{submit}</button>}
            {footer}
          </div>
        )}
      </FormCtx.Provider>
    </form>
  );
}

export function SubmitButton({ children, className = "btn", disabled }: { children: ReactNode; className?: string; disabled?: boolean }) {
  const { busy } = useContext(FormCtx);
  return <button className={className} disabled={busy || disabled}>{busy && <span className="spinner" />}{children}</button>;
}

interface FieldBase { label: ReactNode; name: string; hint?: ReactNode }
function FieldShell({ id, label, name, hint, children }: FieldBase & { id: string; children: ReactNode }) {
  const err = useContext(FormCtx).fields[name];
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <span className="hint" id={`${id}-h`}>{hint}</span>}
      {err && <span className="error" id={`${id}-e`} role="alert">{err}</span>}
    </div>
  );
}
const aria = (id: string, name: string, fields: Record<string, string>, hint: unknown) => ({
  id, name, "aria-invalid": fields[name] ? true : undefined, "aria-describedby": [fields[name] && `${id}-e`, hint && `${id}-h`].filter(Boolean).join(" ") || undefined,
} as const);

export function Field({ label, name, hint, ...input }: FieldBase & Omit<InputHTMLAttributes<HTMLInputElement>, "name">) {
  const id = useId();
  const { fields } = useContext(FormCtx);
  return <FieldShell id={id} label={label} name={name} hint={hint}><input className="input" {...aria(id, name, fields, hint)} {...input} /></FieldShell>;
}
export function MoneyField({ label, name, hint, ...input }: FieldBase & Omit<InputHTMLAttributes<HTMLInputElement>, "name">) {
  const id = useId();
  const { fields } = useContext(FormCtx);
  return (
    <FieldShell id={id} label={label} name={name} hint={hint}>
      <div className="input-money"><span aria-hidden="true">£</span><input className="input" inputMode="decimal" autoComplete="off" placeholder="0.00" {...aria(id, name, fields, hint)} {...input} /></div>
    </FieldShell>
  );
}
export function SelectField({ label, name, hint, children, ...input }: FieldBase & Omit<SelectHTMLAttributes<HTMLSelectElement>, "name">) {
  const id = useId();
  const { fields } = useContext(FormCtx);
  return <FieldShell id={id} label={label} name={name} hint={hint}><select className="select" {...aria(id, name, fields, hint)} {...input}>{children}</select></FieldShell>;
}
export function TextareaField({ label, name, hint, ...input }: FieldBase & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "name">) {
  const id = useId();
  const { fields } = useContext(FormCtx);
  return <FieldShell id={id} label={label} name={name} hint={hint}><textarea className="textarea" {...aria(id, name, fields, hint)} {...input} /></FieldShell>;
}
export function Check({ name, children, ...input }: { name: string; children: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "name" | "type">) {
  const err = useContext(FormCtx).fields[name.replace(/\[\]$/, "")];
  return (
    <div>
      <label className="check"><input type="checkbox" name={name} {...input} /><span>{children}</span></label>
      {err && <span className="form-error" role="alert">{err}</span>}
    </div>
  );
}
export function Choice({ name, value, title, children, ...input }: { name: string; value: string; title: ReactNode; children?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, "name" | "type" | "value" | "title">) {
  return <label className="choice"><input type="radio" name={name} value={value} {...input} /><b>{title}</b>{children && <span>{children}</span>}</label>;
}
/** Shows the server's validation message for a field that has no single input (choice groups, uploads). */
export function FieldError({ name }: { name: string }) {
  const err = useContext(FormCtx).fields[name];
  return err ? <span className="form-error" role="alert">{err}</span> : null;
}

// Dialogs and one-click actions ----------------------------------------------------------------------
export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
  }, [open]);
  if (!open) return null;
  // Rendered into <body> so a dialog opened from inside a form never nests one <form> in another.
  return createPortal(
    <dialog ref={ref} className="dialog" aria-labelledby={title ? id : undefined} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="dialog-body">
        <button type="button" className="dialog-close" aria-label="Close" onClick={onClose}><Icon name="x" size={18} /></button>
        {title && <h3 id={id}>{title}</h3>}{children}
      </div>
    </dialog>,
    document.body,
  );
}

export interface AskField { name: string; label: string; type?: "text" | "textarea" | "money" | "date"; required?: boolean; hint?: string; placeholder?: string; defaultValue?: string }

/**
 * A button that performs one server action. With `confirm` and/or `ask` it first opens a dialog,
 * collecting any extra fields the action needs (a reason, an amount) before anything is sent.
 */
export function ActionButton<T = Record<string, unknown>>({ action, body, children, className = "btn btn-secondary", confirm, ask, title, confirmLabel, success, onDone, disabled }: {
  action: string; body?: Record<string, unknown>; children: ReactNode; className?: string; confirm?: ReactNode; ask?: AskField[]; title?: string; confirmLabel?: string;
  success?: string; onDone?: (data: T) => void; disabled?: boolean;
}) {
  const { run, busy } = useAction();
  const [open, setOpen] = useState(false);
  if (!confirm && !ask) {
    return (
      <button type="button" className={className} disabled={busy || disabled} onClick={async () => { const d = await run<T>(action, body, { success }); if (d != null) onDone?.(d); }}>
        {busy && <span className="spinner" />}{children}
      </button>
    );
  }
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>{children}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title ?? (typeof children === "string" ? children : "Confirm")}>
        <ActionForm<T> action={action} extra={body} success={success} onDone={(d) => { setOpen(false); onDone?.(d); }} submit={null}>
          {confirm && <p className="soft">{confirm}</p>}
          {ask?.map((f) => f.type === "textarea" ? <TextareaField key={f.name} {...f} />
            : f.type === "money" ? <MoneyField key={f.name} {...f} type="text" />
            : <Field key={f.name} {...f} type={f.type ?? "text"} />)}
          <div className="dialog-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Back</button>
            <SubmitButton className={className.includes("btn-danger") ? "btn btn-danger" : "btn"}>{confirmLabel ?? children}</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </>
  );
}

/** A button that opens a dialog containing an arbitrary form. `children` receives a `close` callback. */
export function DialogButton({ label, title, className = "btn btn-secondary", children, disabled }: { label: ReactNode; title?: string; className?: string; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>{label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title ?? (typeof label === "string" ? label : undefined)}>{children(() => setOpen(false))}</Dialog>
    </>
  );
}

// Uploads --------------------------------------------------------------------------------------------
export interface UploadedFile { key: string; url: string; filename?: string | null }
const isImage = (key: string) => /\.(jpe?g|png|webp)$/i.test(key);

/** Uploads straight to storage via POST /api/upload and keeps the resulting keys in hidden inputs. */
export function Uploader({ name, purpose, multiple = false, max = multiple ? 6 : 1, pdf = false, label = "Add a photo", hint, initial = [], onChange }: {
  name: string; purpose: string; multiple?: boolean; max?: number; pdf?: boolean; label?: string; hint?: string; initial?: UploadedFile[]; onChange?: (files: UploadedFile[]) => void;
}) {
  const [files, setFiles] = useState<UploadedFile[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = (next: UploadedFile[]) => { setFiles(next); onChange?.(next); };
  async function onPick(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    setError(null);
    let next = files;
    for (const file of Array.from(list).slice(0, Math.max(0, max - (multiple ? files.length : 0)))) {
      const fd = new FormData();
      fd.set("purpose", purpose);
      fd.set("file", file);
      try {
        const res = await fetch("/api/upload", { method: "POST", body: fd, credentials: "same-origin" });
        const json = (await res.json()) as { ok?: boolean; data?: UploadedFile; error?: ApiError };
        if (!json.ok || !json.data) { setError(json.error?.message ?? "That file couldn't be uploaded."); break; }
        next = multiple ? [...next, json.data] : [json.data];
      } catch {
        setError("The upload didn't complete. Check your connection and try again.");
        break;
      }
    }
    update(next);
    setBusy(false);
  }
  const full = multiple && files.length >= max;
  return (
    <div className="stack stack-s">
      {files.length > 0 && (
        <div className="files">
          {files.map((f) => (
            <div className="file" key={f.key}>
              {isImage(f.key) ? <img src={f.url} alt={f.filename ?? "Uploaded file"} /> : <span>{f.filename ?? "Document"}</span>}
              <button type="button" aria-label="Remove file" onClick={() => update(files.filter((x) => x.key !== f.key))}><Icon name="x" size={14} /></button>
              <input type="hidden" name={multiple ? `${name}[]` : name} value={f.key} />
            </div>
          ))}
        </div>
      )}
      {!full && (
        <label className="dropzone">
          <input type="file" accept={pdf ? "image/jpeg,image/png,image/webp,application/pdf" : "image/jpeg,image/png,image/webp"} multiple={multiple} disabled={busy} onChange={(e) => { void onPick(e.currentTarget.files); e.currentTarget.value = ""; }} />
          {busy ? <span className="spinner" /> : <Icon name={pdf ? "upload" : "camera"} />}
          <span><b>{busy ? "Uploading…" : files.length && !multiple ? "Replace file" : label}</b><br /><span className="small muted">{hint ?? `JPEG, PNG or WebP${pdf ? ", or a PDF" : ""}, up to 8 MB${multiple ? ` · up to ${max}` : ""}.`}</span></span>
        </label>
      )}
      {error && <span className="form-error" role="alert">{error}</span>}
    </div>
  );
}

export function FileLinks({ keys }: { keys: (string | { key: string; filename?: string | null })[] }) {
  if (!keys.length) return null;
  return (
    <div className="files">
      {keys.map((k) => {
        const key = typeof k === "string" ? k : k.key;
        return <a className="file" key={key} href={fileUrl(key)} target="_blank" rel="noreferrer">{isImage(key) ? <img src={fileUrl(key)} alt="Attachment" loading="lazy" /> : <span>{(typeof k !== "string" && k.filename) || "Open PDF"}</span>}</a>;
      })}
    </div>
  );
}

// Display --------------------------------------------------------------------------------------------
type Tone = "plain" | "blue" | "orange" | "yellow" | "green" | "red" | "ink";
export function Badge({ tone = "plain", children, dot = true }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return <span className={`badge${tone === "plain" ? "" : ` badge-${tone}`}${dot ? "" : " plain"}`}>{children}</span>;
}

const STATUS_TONES: Record<string, Tone> = {
  matching: "yellow", unassigned: "red", quote_requested: "yellow", quoted: "blue", accepted: "orange", awaiting_approval: "orange", confirmed: "blue", en_route: "blue", in_progress: "blue", completed: "green", disputed: "red",
  pending_payment: "yellow", placed: "blue", assigned: "blue", shopping: "orange", awaiting_substitution: "yellow", purchased: "orange", delivered: "green",
  approved: "green", active: "green", accepted_doc: "green", published: "green", paid: "green", succeeded: "green", resolved: "green", in_stock: "green", settled: "green", open: "blue", offered: "blue",
  pending: "yellow", new: "yellow", draft: "plain", info_requested: "yellow", partially_refunded: "yellow", unpaid: "yellow", blocked: "yellow", owed: "yellow",
  submitted: "yellow", recorded: "yellow", proposed: "yellow", found: "green", substituted: "blue", unavailable: "red", transferred: "green", reversed: "red", none: "plain", queued: "plain", withdrawn: "plain", superseded: "plain",
  rejected: "red", suspended: "red", failed: "red", declined: "red", hidden: "red", out_of_stock: "red", refunded: "plain", cancelled: "plain", expired: "plain", archived: "plain",
};
/** A stored status rendered as-is: the text is the real state, the colour only groups similar states. */
export function StatusBadge({ status, labels }: { status: string; labels?: Record<string, string> }) {
  return <Badge tone={STATUS_TONES[status] ?? "plain"}>{labels?.[status] ?? humanise(status)}</Badge>;
}

export const Money = ({ pence, className }: { pence: number | null | undefined; className?: string }) => <span className={className ? `num ${className}` : "num"}>{gbp(pence)}</span>;

export function Notice({ tone = "plain", icon, children }: { tone?: "plain" | "info" | "warn" | "error" | "ok"; icon?: IconName; children: ReactNode }) {
  const fallback: IconName = tone === "ok" ? "check" : tone === "error" || tone === "warn" ? "alert" : "info";
  return <div className={tone === "plain" ? "notice" : `notice notice-${tone}`} role={tone === "error" ? "alert" : undefined}><Icon name={icon ?? fallback} /><div className="grow">{children}</div></div>;
}

export function Empty({ title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function PageHead({ title, sub, back, backLabel = "Back", actions, eyebrow }: { title: ReactNode; sub?: ReactNode; back?: string; backLabel?: string; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <header>
      {back && <Link className="back" to={back}><Icon name="arrow-left" size={16} />{backLabel}</Link>}
      <div className="page-head">
        <div className="stack stack-s">
          {eyebrow && <span className="eyebrow">{eyebrow}</span>}
          <h1>{title}</h1>
          {sub && <p className="muted">{sub}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
    </header>
  );
}

export function Stat({ value, label, to, alert }: { value: ReactNode; label: ReactNode; to?: string; alert?: boolean }) {
  const cls = `stat${to ? " stat-link" : ""}${alert ? " stat-alert" : ""}`;
  const inner = <><span className="v">{value}</span><span className="l">{label}</span></>;
  return to ? <Link className={cls} to={to}>{inner}</Link> : <div className={cls}>{inner}</div>;
}

export function Panel({ title, actions, children, flush }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <section className="panel">
      {(title || actions) && <div className="panel-head">{typeof title === "string" ? <h3>{title}</h3> : title}{actions && <div className="row row-s">{actions}</div>}</div>}
      {flush ? children : <div className="panel-body">{children}</div>}
    </section>
  );
}

/** Pill navigation between sibling pages. */
export function LinkTabs({ items }: { items: { to: string; label: ReactNode; count?: number; end?: boolean }[] }) {
  return (
    <nav className="tabs">
      {items.map((t) => <NavLink key={t.to} to={t.to} end={t.end ?? true} className="tab">{t.label}{t.count ? <span className="count">{t.count}</span> : null}</NavLink>)}
    </nav>
  );
}

/** Pill filter bound to one query-string parameter; the server does the filtering. */
export function FilterTabs({ param, options, keep = [] }: { param: string; options: { value: string; label: ReactNode }[]; keep?: string[] }) {
  const [sp] = useSearchParams();
  const current = sp.get(param) ?? "";
  const href = (value: string) => {
    const next = new URLSearchParams();
    for (const k of keep) if (sp.get(k)) next.set(k, sp.get(k)!);
    if (value) next.set(param, value);
    const s = next.toString();
    return s ? `?${s}` : "?";
  };
  return (
    <nav className="tabs">
      {options.map((o) => <Link key={o.value} to={href(o.value)} className="tab" aria-current={current === o.value ? "page" : undefined} preventScrollReset>{o.label}</Link>)}
    </nav>
  );
}

/** A GET search box that keeps the listed query parameters. */
export function SearchForm({ placeholder = "Search", param = "q", keep = [] }: { placeholder?: string; param?: string; keep?: string[] }) {
  const [sp] = useSearchParams();
  return (
    <form method="get" className="searchbox" role="search" style={{ maxWidth: 360 }}>
      <Icon name="search" size={18} />
      {keep.map((k) => sp.get(k) ? <input key={k} type="hidden" name={k} value={sp.get(k)!} /> : null)}
      <input type="search" name={param} defaultValue={sp.get(param) ?? ""} placeholder={placeholder} aria-label={placeholder} />
    </form>
  );
}

export function Pager({ page, hasMore }: { page: number; hasMore: boolean }) {
  const [sp] = useSearchParams();
  if (page <= 1 && !hasMore) return null;
  const href = (p: number) => {
    const next = new URLSearchParams(sp);
    if (p <= 1) next.delete("page");
    else next.set("page", String(p));
    const s = next.toString();
    return s ? `?${s}` : "?";
  };
  return (
    <nav className="pager" aria-label="Pages">
      {page > 1 ? <Link className="btn btn-secondary btn-s" to={href(page - 1)}><Icon name="chevron-left" size={16} />Previous</Link> : <span />}
      <span className="small muted">Page {page}</span>
      {hasMore ? <Link className="btn btn-secondary btn-s" to={href(page + 1)}>Next<Icon name="chevron-right" size={16} /></Link> : <span />}
    </nav>
  );
}

export interface TimelineEvent { type: string; note: string | null; created_at: number; actor?: string | null }
export function Timeline({ events, labels }: { events: TimelineEvent[]; labels?: Record<string, string> }) {
  if (!events.length) return <p className="muted small">Nothing recorded yet.</p>;
  return (
    <ol className="timeline">
      {events.map((e, i) => (
        <li key={i}>
          <div className="strong">{labels?.[e.type] ?? humanise(e.type)}</div>
          {e.note && <div className="small soft">{e.note}</div>}
          <div className="tiny muted">{fmtShort(e.created_at)}{e.actor ? ` · ${e.actor}` : ""}</div>
        </li>
      ))}
    </ol>
  );
}

export interface ThreadData { open: boolean; role: string; messages: { id: string; mine: boolean; sender: string; staff: boolean; body: string; created_at: number }[] }
export function Thread({ type, id, thread, now, closedNote = "Messaging opens once someone is assigned." }: { type: "booking" | "order" | "case" | "request"; id: string; thread: ThreadData; now: number; closedNote?: string }) {
  const { run, busy } = useAction();
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const count = thread.messages.length;
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [count]);
  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    const res = await run<{ emailed?: boolean; emailReason?: string | null }>("message.send", { type, id, body });
    if (res == null) return;
    setText("");
    // Replies to someone without an account are delivered by email; say plainly whether that happened.
    if (res.emailed === true) toast("Reply emailed.");
    else if (res.emailed === false) toast(`Saved here, but not emailed. ${res.emailReason ?? ""}`.trim(), true);
  }
  return (
    <div className="stack">
      {count === 0 ? <p className="muted small">No messages yet.</p> : (
        <div className="thread" ref={box} tabIndex={0} aria-label="Messages">
          {thread.messages.map((m) => (
            <div key={m.id} className={`msg${m.mine ? " mine" : ""}${m.staff ? " staff" : ""}`}>
              {m.body}
              <span className="meta">{m.mine ? "You" : m.sender} · {ago(m.created_at, now)}</span>
            </div>
          ))}
        </div>
      )}
      {thread.open ? (
        <form className="composer" onSubmit={send}>
          <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a message" aria-label="Message" maxLength={2000} rows={1}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(e); }} />
          <button className="btn btn-icon" disabled={busy || !text.trim()} aria-label="Send message">{busy ? <span className="spinner" /> : <Icon name="arrow-up" />}</button>
        </form>
      ) : <p className="muted small">{closedNote}</p>}
    </div>
  );
}

/** Launch blockers, shown to staff verbatim so they know exactly what is still outstanding. */
export function Blockers({ items }: { items: string[] }) {
  if (!items.length) return null;
  return <ul className="small stack stack-s" style={{ listStyle: "disc", paddingLeft: "1.2em" }}>{items.map((b) => <li key={b}>{b}</li>)}</ul>;
}
