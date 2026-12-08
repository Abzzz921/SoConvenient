-- Additive columns only. Existing rows keep NULL, which means "no type recorded" / "no email due" / "not archived".

-- What a notification is about, and whether an email alert is owed for it.
-- email_state: NULL (in-app only), 'pending', 'sending', 'sent', 'failed' or 'skipped'.
ALTER TABLE notifications ADD COLUMN kind TEXT;
ALTER TABLE notifications ADD COLUMN email_state TEXT;
ALTER TABLE notifications ADD COLUMN emailed_at INTEGER;
CREATE INDEX notifications_email ON notifications(created_at) WHERE email_state = 'pending';

-- A provider can put away a listing they no longer offer. The row, its bookings and its history stay.
ALTER TABLE listings ADD COLUMN archived_at INTEGER;

-- Category copy: describe the service plainly.
UPDATE categories SET description = 'Walking, sitting and day-to-day care for pets.' WHERE id = 'pet-services' AND description = 'Trusted help for pets.';
