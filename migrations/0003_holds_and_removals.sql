-- Additive columns only. Existing rows keep NULL, which means "not removed" / "not on hold".

-- An applicant can withdraw a document that has not been accepted. The row (and any staff review
-- recorded on it) is kept; only the stored file is deleted.
ALTER TABLE documents ADD COLUMN removed_at INTEGER;

-- Why a provider transfer for this booking is currently blocked. NULL whenever it is not blocked.
ALTER TABLE bookings ADD COLUMN transfer_hold_reason TEXT;

-- Staff hold on every transfer to a provider, with the reason given and who placed it.
ALTER TABLE provider_profiles ADD COLUMN payout_hold_reason TEXT;
ALTER TABLE provider_profiles ADD COLUMN payout_hold_at INTEGER;
ALTER TABLE provider_profiles ADD COLUMN payout_hold_by TEXT REFERENCES users(id);
