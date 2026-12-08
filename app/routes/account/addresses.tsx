import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { listAddresses } from "~/.server/comms";
import { q, userCtx } from "~/.server/load";
import { AddressForm } from "~/components/bookform";
import { pageTitle } from "~/components/shell";
import { ActionButton, DialogButton, Empty, PageHead } from "~/components/ui";

export async function loader(args: LoaderFunctionArgs) {
  return { addresses: await q(listAddresses(await userCtx(args))) };
}

export const meta = () => pageTitle("Your addresses");

export default function Addresses() {
  const { addresses } = useLoaderData<typeof loader>();
  const add = <DialogButton label="Add an address" className="btn" title="Add an address">{(close) => <AddressForm onDone={close} />}</DialogButton>;
  return (
    <div className="stack stack-l">
      <PageHead title="Addresses" sub="Used for service bookings and deliveries." actions={add} />
      {addresses.length === 0 ? <Empty icon="pin" title="No saved addresses" action={add}>Add an address to book a service or have shopping delivered.</Empty> : (
        <div className="grid cols-2">
          {addresses.map((a) => (
            <div key={a.id} className="card stack">
              <div className="stack stack-s">
                <h3>{a.label ?? a.line1}</h3>
                <p className="soft">{a.line1}{a.line2 ? `, ${a.line2}` : ""}<br />{a.city} {a.postcode}</p>
                {a.notes && <p className="small muted">Access notes: {a.notes}</p>}
              </div>
              <div className="row">
                <DialogButton label="Edit" className="btn btn-secondary btn-s" title="Edit address">{(close) => <AddressForm address={a} onDone={close} />}</DialogButton>
                <ActionButton action="address.delete" body={{ id: a.id }} className="btn btn-danger btn-s" confirm="Remove this address? Existing bookings and orders keep their own copy." confirmLabel="Remove" success="Address removed.">Remove</ActionButton>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
