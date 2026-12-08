import { Link, useNavigate } from "react-router";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionForm, Choice, Field, TextareaField, Uploader } from "~/components/ui";

export const meta = () => pageTitle("Request anything", "Can't find the service or product you need? Tell SoConvenient and our team will see if we can help.");

export default function RequestAnything() {
  const { user } = useRoot();
  const navigate = useNavigate();
  return (
    <div className="wrap wrap-mid section-tight theme-request">
      <div className="stack stack-l">
        <header className="stack">
          <span className="eyebrow">Request anything</span>
          <h1>Not in the catalogue? Ask us.</h1>
          <p className="lede">Describe the service or product you need. A member of our team reads every request and replies to tell you whether — and how — we can help.</p>
        </header>
        <div className="steps-3">
          <div className="step"><h3>Tell us what you need</h3><p className="soft">As much detail as you can, with photos or documents if useful.</p></div>
          <div className="step"><h3>We review it</h3><p className="soft">A real person looks into it and may ask a question or two.</p></div>
          <div className="step"><h3>You decide</h3><p className="soft">A request is only a conversation. Nothing is booked or charged unless you go ahead.</p></div>
        </div>
        <div className="card">
          {user ? (
            <ActionForm<{ id: string }> action="request.create" submit="Send request" submitClass="btn btn-butter btn-l" onDone={(d) => navigate(`/account/requests/${d.id}`)}>
              <fieldset>
                <legend>What kind of request is it?</legend>
                <div className="choices">
                  <Choice name="kind" value="service" title="A service" defaultChecked>Something you need done.</Choice>
                  <Choice name="kind" value="product" title="A product">Something you'd like bought and delivered.</Choice>
                  <Choice name="kind" value="other" title="Something else">Anything that doesn't fit.</Choice>
                </div>
              </fieldset>
              <Field name="title" label="In a few words" required maxLength={150} placeholder="e.g. Assemble a garden shed" />
              <TextareaField name="description" label="Details" required maxLength={4000} placeholder="What, where, when, and anything else that would help us." style={{ minHeight: 160 }} />
              <Field name="postcode" label="Postcode (optional)" maxLength={10} autoComplete="postal-code" hint="Helps us check who could help near you." style={{ maxWidth: 220 }} />
              <div className="field"><span className="label">Attachments (optional)</span><Uploader name="attachment_keys" purpose="request" multiple max={5} pdf label="Add photos or a PDF" /></div>
            </ActionForm>
          ) : (
            <div className="stack">
              <h3>Sign in to send a request</h3>
              <p className="soft">We reply in your account so the conversation stays in one place.</p>
              <div className="row"><Link className="btn btn-butter" to="/signin?next=/request">Sign in</Link><Link className="btn btn-secondary" to="/register?next=/request">Create an account</Link></div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
