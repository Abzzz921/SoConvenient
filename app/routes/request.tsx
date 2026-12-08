import { Link, useNavigate } from "react-router";
import { pageTitle, useRoot } from "~/components/shell";
import { ActionForm, Choice, Field, TextareaField, Uploader } from "~/components/ui";

export const meta = () => pageTitle("Request anything", "Can't find the service or product you need? Tell SoConvenient and our team will see if we can help.");

export default function RequestAnything() {
  const { user } = useRoot();
  const navigate = useNavigate();
  return (
    <div className="wrap wrap-narrow section-tight">
      <div className="stack stack-l">
        <header className="stack">
          <h1>Request anything</h1>
          <p className="lede">Describe the service or product you need. Our team reads every request and replies to say whether we can help.</p>
          <p className="small muted">Nothing is booked or charged from a request.</p>
        </header>
        {user ? (
          <ActionForm<{ id: string }> action="request.create" submit="Send request" onDone={(d) => navigate(`/account/requests/${d.id}`)}>
            <fieldset>
              <legend>What kind of request is it?</legend>
              <div className="choices">
                <Choice name="kind" value="service" title="A service" defaultChecked>Something you need done.</Choice>
                <Choice name="kind" value="product" title="A product">Something you'd like bought and delivered.</Choice>
                <Choice name="kind" value="other" title="Something else">Anything that doesn't fit.</Choice>
              </div>
            </fieldset>
            <Field name="title" label="In a few words" required maxLength={150} placeholder="e.g. Assemble a garden shed" />
            <TextareaField name="description" label="Details" required maxLength={4000} placeholder="What, where and when." style={{ minHeight: 160 }} />
            <Field name="postcode" label="Postcode (optional)" maxLength={10} autoComplete="postal-code" hint="Helps us check who could help near you." style={{ maxWidth: 220 }} />
            <div className="field"><span className="label">Attachments (optional)</span><Uploader name="attachment_keys" purpose="request" multiple max={5} pdf label="Add photos or a PDF" /></div>
          </ActionForm>
        ) : (
          <div className="stack">
            <p className="soft">Sign in to send a request. We reply in your account.</p>
            <div className="row"><Link className="btn" to="/signin?next=/request">Sign in</Link><Link className="btn btn-secondary" to="/register?next=/request">Create an account</Link></div>
          </div>
        )}
      </div>
    </div>
  );
}
