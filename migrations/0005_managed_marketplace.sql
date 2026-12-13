-- Managed marketplace: customers ask for a service, SoConvenient matches or allocates a provider, and several
-- providers can quote for the same request.

-- Where the trader is established. Shown to a customer only once that provider has confirmed the job and before
-- payment is taken. NULL means "not supplied yet": the provider cannot take work until it is.
ALTER TABLE provider_profiles ADD COLUMN business_address TEXT;

-- 'auto': chosen by the matcher. 'staff': allocated by SoConvenient.
ALTER TABLE booking_offers ADD COLUMN source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto','staff'));

-- What a provider commits to when quoting: how soon they can attend an as-soon-as-possible job, and how long it takes.
ALTER TABLE booking_revisions ADD COLUMN arrival_minutes INTEGER;
ALTER TABLE booking_revisions ADD COLUMN duration_minutes INTEGER;

-- A quotation request no longer belongs to one provider until the customer accepts a quote. The offer and any quote
-- already sent keep the provider's id, so nothing is lost.
UPDATE bookings SET provider_id = NULL, listing_id = NULL, accepted_at = NULL WHERE status IN ('quote_requested','quoted');
UPDATE bookings SET status = 'quote_requested' WHERE status = 'matching' AND pricing_type = 'quote';

-- Customers no longer choose a listing, so every published listing is open to matching.
UPDATE listings SET allow_auto = 1;
