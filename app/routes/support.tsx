import { useState } from "react";
import { Link, useLoaderData, useNavigate, type LoaderFunctionArgs } from "react-router";
import { one } from "~/.server/core";
import { ctxOf, param } from "~/.server/load";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionForm, Field, Notice, TextareaField } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  const ctx = await ctxOf(args);
  const url = new URL(args.request.url);
  const orderId = param(url, "order");
  const bookingId = param(url, "booking");
  // Only offer to attach a booking/order the signed-in person is actually party to.
  let about: { type: "booking" | "order"; id: string; ref: string } | null = null;
  if (ctx.user && orderId) {
    const o = await one<{ ref: string }>(ctx.db, "SELECT ref FROM orders WHERE id = ? AND (customer_id = ? OR driver_id = ?)", orderId, ctx.user.id, ctx.user.id);
    if (o) about = { type: "order", id: orderId, ref: o.ref };
  } else if (ctx.user && bookingId) {
    const b = await one<{ ref: string }>(ctx.db, "SELECT ref FROM bookings WHERE id = ? AND (customer_id = ? OR provider_id = ?)", bookingId, ctx.user.id, ctx.user.id);
    if (b) about = { type: "booking", id: bookingId, ref: b.ref };
  }
  return { about };
}

export const meta = () => pageTitle("Support", "Contact the SoConvenient team about a booking, an order or your account.");

export default function Support() {
  const { about } = useLoaderData<typeof loader>();
  const { user } = useRoot();
  const navigate = useNavigate();
  const [sent, setSent] = useState<string | null>(null);
  return (
    <div className="wrap wrap-narrow section-tight">
      <div className="stack stack-l">
        <header className="stack">
          <span className="eyebrow">Support</span>
          <h1>How can we help?</h1>
          <p className="lede">Send us a message and a member of the team will reply{user ? " in your account" : " by email"}.</p>
        </header>
        {user && <p className="muted">For a problem with a specific booking or order, open it from <Link className="link" to="/account">your account</Link> so we have the details. <Link className="link" to="/account/support">See your existing conversations</Link>.</p>}
        {sent ? (
          <Notice tone="ok"><b>Message received — reference {sent}.</b><br />We'll reply to the email address you gave. Please keep the reference for your records.</Notice>
        ) : (
          <div className="card">
            <ActionForm<{ id: string; ref: string }> action="support.create" submit="Send message" submitClass="btn btn-l" extra={about ? { entity_type: about.type, entity_id: about.id } : undefined}
              onDone={(d) => (user ? navigate(`/account/support/${d.id}`) : setSent(d.ref))}>
              {about && <Notice icon="info">This message will be linked to {about.type} <b>{about.ref}</b>.</Notice>}
              {!user && (
                <div className="fields-2">
                  <Field name="contact_name" label="Your name" required maxLength={100} autoComplete="name" />
                  <Field name="contact_email" label="Email" type="email" required autoComplete="email" />
                </div>
              )}
              <Field name="subject" label="Subject" required maxLength={150} defaultValue={about ? `Help with ${about.type} ${about.ref}` : ""} />
              <TextareaField name="message" label="Message" required maxLength={4000} style={{ minHeight: 160 }} placeholder="Tell us what's happened and how we can help." />
            </ActionForm>
          </div>
        )}
        <p className="small muted">If someone is in danger or there's an emergency, call 999. SoConvenient support can't respond to emergencies.</p>
      </div>
    </div>
  );
}
