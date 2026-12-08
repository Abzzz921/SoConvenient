-- SoConvenient schema. Money is integer GBP pence. Times are Unix milliseconds (UTC).
-- Financial and history tables are append-only by convention: never hard-delete.

-- Identity ------------------------------------------------------------------
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  account_type TEXT NOT NULL DEFAULT 'individual' CHECK (account_type IN ('individual','business')),
  business_name TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  email_verified_at INTEGER,
  created_at INTEGER NOT NULL
);

-- Staff roles only. Provider/driver capability derives from an approved profile.
CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('admin','operations','support')),
  granted_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,               -- SHA-256 of the cookie token
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_tokens (
  id TEXT PRIMARY KEY,               -- SHA-256 of the emailed/printed token
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset','bootstrap')),
  user_id TEXT REFERENCES users(id),
  email TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, bucket)
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT,                        -- JSON; NULL means explicitly unconfigured
  updated_by TEXT REFERENCES users(id),
  updated_at INTEGER
);

-- Founder-approved policy documents shown publicly. Empty at launch: nothing is invented.
CREATE TABLE policies (
  slug TEXT PRIMARY KEY CHECK (slug IN ('terms','privacy','cancellations')),
  body TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES users(id),
  updated_at INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  reason TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX audit_created ON audit_log(created_at);
CREATE INDEX audit_entity ON audit_log(entity_type, entity_id);

CREATE TABLE addresses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT,
  line1 TEXT NOT NULL,
  line2 TEXT,
  city TEXT NOT NULL,
  postcode TEXT NOT NULL,
  outward TEXT NOT NULL,
  lat REAL,
  lng REAL,
  notes TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX addresses_user ON addresses(user_id);

CREATE TABLE uploads (
  key TEXT PRIMARY KEY,              -- R2 object key
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  filename TEXT,
  entity_type TEXT,
  entity_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX uploads_entity ON uploads(entity_type, entity_id);

-- Taxonomy -----------------------------------------------------------------
CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES categories(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('service','retail')),
  icon TEXT,
  regulated INTEGER NOT NULL DEFAULT 0,
  required_checks TEXT,              -- free-text description of evidence staff must review
  active INTEGER NOT NULL DEFAULT 1, -- visible in browsing
  bookings_enabled INTEGER NOT NULL DEFAULT 1, -- staff activation; regulated categories start at 0
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX categories_parent ON categories(parent_id);

-- Service providers --------------------------------------------------------
CREATE TABLE provider_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  type TEXT NOT NULL CHECK (type IN ('individual','company')),
  display_name TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  company_number TEXT,
  bio TEXT,
  phone TEXT NOT NULL,
  base_postcode TEXT NOT NULL,
  lat REAL,
  lng REAL,
  uk_wide INTEGER NOT NULL DEFAULT 0,
  areas TEXT NOT NULL DEFAULT '[]',  -- JSON array of postcode prefixes, e.g. ["RM","IG11"]
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
  review_reason TEXT,
  online INTEGER NOT NULL DEFAULT 0,
  auto_accept INTEGER NOT NULL DEFAULT 0,
  avatar_key TEXT,
  stripe_account_id TEXT,
  stripe_details_submitted INTEGER NOT NULL DEFAULT 0,
  stripe_transfers_enabled INTEGER NOT NULL DEFAULT 0,
  stripe_payouts_enabled INTEGER NOT NULL DEFAULT 0,
  submitted_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT REFERENCES users(id),
  updated_at INTEGER NOT NULL
);

-- Per top-level category eligibility, reviewed by staff, optionally expiring with the evidence.
CREATE TABLE provider_categories (
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  category_id TEXT NOT NULL REFERENCES categories(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  expires_at INTEGER,
  note TEXT,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at INTEGER,
  PRIMARY KEY (provider_id, category_id)
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  context TEXT NOT NULL CHECK (context IN ('provider','driver')),
  kind TEXT NOT NULL,
  upload_key TEXT NOT NULL REFERENCES uploads(key),
  expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','rejected')),
  note TEXT,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX documents_user ON documents(user_id);

CREATE TABLE listings (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  category_id TEXT NOT NULL REFERENCES categories(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  pricing_type TEXT NOT NULL CHECK (pricing_type IN ('fixed','hourly','quote')),
  price_pence INTEGER CHECK (price_pence IS NULL OR price_pence > 0),
  min_minutes INTEGER,               -- hourly: minimum billable duration
  duration_minutes INTEGER NOT NULL DEFAULT 60, -- calendar time reserved per booking
  urgent_available INTEGER NOT NULL DEFAULT 0,
  urgent_price_pence INTEGER CHECK (urgent_price_pence IS NULL OR urgent_price_pence > 0),
  allow_manual INTEGER NOT NULL DEFAULT 1,
  allow_auto INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','suspended')),
  moderation_note TEXT,
  image_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX listings_cat ON listings(category_id, status);
CREATE INDEX listings_provider ON listings(provider_id);

CREATE TABLE availability (
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0 = Sunday, Europe/London
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  PRIMARY KEY (provider_id, weekday, start_min)
);

CREATE TABLE provider_blocks (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX blocks_provider ON provider_blocks(provider_id, start_at);

-- Service bookings ---------------------------------------------------------
CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES users(id),
  category_id TEXT NOT NULL REFERENCES categories(id),
  listing_id TEXT REFERENCES listings(id),
  provider_id TEXT REFERENCES provider_profiles(user_id),
  mode TEXT NOT NULL CHECK (mode IN ('manual','auto')),
  timing TEXT NOT NULL CHECK (timing IN ('asap','scheduled')),
  urgent INTEGER NOT NULL DEFAULT 0,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  hours_x2 INTEGER,                  -- hourly bookings: half-hour units requested
  max_price_pence INTEGER,           -- auto matching: the highest unit price the customer consented to
  addr_line1 TEXT NOT NULL,
  addr_line2 TEXT,
  addr_city TEXT NOT NULL,
  addr_postcode TEXT NOT NULL,
  addr_outward TEXT NOT NULL,
  addr_lat REAL,
  addr_lng REAL,
  addr_notes TEXT,
  description TEXT NOT NULL,
  pricing_type TEXT CHECK (pricing_type IN ('fixed','hourly','quote')),
  unit_price_pence INTEGER,
  labour_pence INTEGER,
  materials_pence INTEGER NOT NULL DEFAULT 0,
  total_pence INTEGER,               -- agreed total (labour + materials); NULL until priced
  commission_pence INTEGER,
  entitlement_pence INTEGER,
  tip_pence INTEGER NOT NULL DEFAULT 0,
  paid_pence INTEGER NOT NULL DEFAULT 0,
  refunded_pence INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('matching','unassigned','quote_requested','quoted','accepted','confirmed','en_route','in_progress','completed','cancelled','disputed')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','partially_refunded','refunded')),
  transfer_status TEXT NOT NULL DEFAULT 'none' CHECK (transfer_status IN ('none','blocked','transferred','reversed')),
  status_before_dispute TEXT,
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  started_at INTEGER,
  completed_at INTEGER,
  customer_confirmed_at INTEGER
);
CREATE INDEX bookings_customer ON bookings(customer_id, created_at);
CREATE INDEX bookings_provider ON bookings(provider_id, start_at);
CREATE INDEX bookings_status ON bookings(status);

CREATE TABLE booking_offers (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  listing_id TEXT NOT NULL REFERENCES listings(id),
  rank INTEGER NOT NULL,
  unit_price_pence INTEGER,
  status TEXT NOT NULL CHECK (status IN ('queued','pending','accepted','declined','expired','withdrawn')),
  offered_at INTEGER,
  expires_at INTEGER,
  responded_at INTEGER,
  UNIQUE (booking_id, provider_id)
);
CREATE INDEX offers_provider ON booking_offers(provider_id, status);
CREATE INDEX offers_booking ON booking_offers(booking_id, rank);

-- Quotes and post-agreement change requests. Every revision is retained.
CREATE TABLE booking_revisions (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  kind TEXT NOT NULL CHECK (kind IN ('quote','change')),
  labour_pence INTEGER NOT NULL CHECK (labour_pence >= 0),
  materials_pence INTEGER NOT NULL DEFAULT 0 CHECK (materials_pence >= 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','superseded')),
  created_at INTEGER NOT NULL,
  responded_at INTEGER
);
CREATE INDEX revisions_booking ON booking_revisions(booking_id);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id),
  customer_id TEXT NOT NULL REFERENCES users(id),
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  listing_id TEXT REFERENCES listings(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','hidden')),
  reported_at INTEGER,
  reported_by TEXT REFERENCES users(id),
  report_reason TEXT,
  moderated_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX reviews_provider ON reviews(provider_id, status);

-- Retail -------------------------------------------------------------------
CREATE TABLE retailers (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('grocery','general')),
  description TEXT,
  active INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  retailer_id TEXT NOT NULL REFERENCES retailers(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  postcode TEXT NOT NULL,
  lat REAL,
  lng REAL,
  hours TEXT NOT NULL DEFAULT '{}',  -- JSON {"0":[open_min,close_min]|null,...}; missing day = not recorded
  hours_source TEXT,
  hours_checked_at INTEGER,
  published INTEGER NOT NULL DEFAULT 0,
  checkout_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX branches_retailer ON branches(retailer_id);

CREATE TABLE coverage_areas (
  outward TEXT PRIMARY KEY,          -- postcode outward code served for retail delivery, e.g. RM9
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE delivery_slots (
  id TEXT PRIMARY KEY,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity >= 0),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  category_id TEXT REFERENCES categories(id),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT,
  description TEXT,
  image_key TEXT,
  source TEXT,                       -- where the price/details were verified
  checked_at INTEGER,                -- when they were verified
  age_restricted INTEGER NOT NULL DEFAULT 0,
  orderable INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (branch_id, slug)
);
CREATE INDEX products_branch ON products(branch_id, status);

CREATE TABLE variants (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  label TEXT NOT NULL DEFAULT '',    -- size / colour; empty for single-variant products
  unit TEXT,                         -- e.g. 500g, 2 litres, each
  cost_pence INTEGER NOT NULL CHECK (cost_pence > 0), -- verified shelf price
  availability TEXT NOT NULL DEFAULT 'unknown' CHECK (availability IN ('unknown','in_stock','out_of_stock')),
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE (product_id, label)
);

CREATE TABLE cart_items (
  user_id TEXT NOT NULL REFERENCES users(id),
  variant_id TEXT NOT NULL REFERENCES variants(id),
  qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 99),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, variant_id)
);

CREATE TABLE driver_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  legal_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  base_postcode TEXT NOT NULL,
  vehicle TEXT,
  areas TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
  review_reason TEXT,
  checks_expire_at INTEGER,
  available INTEGER NOT NULL DEFAULT 0,
  is_staff_shopper INTEGER NOT NULL DEFAULT 0, -- founder/staff purchasing with company funds
  submitted_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT REFERENCES users(id),
  updated_at INTEGER NOT NULL
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES users(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  kind TEXT NOT NULL CHECK (kind IN ('grocery','general')),
  driver_id TEXT REFERENCES driver_profiles(user_id),
  slot_date TEXT NOT NULL,           -- YYYY-MM-DD (Europe/London)
  slot_id TEXT NOT NULL REFERENCES delivery_slots(id),
  slot_start_min INTEGER NOT NULL,
  slot_end_min INTEGER NOT NULL,
  substitution_pref TEXT NOT NULL CHECK (substitution_pref IN ('ask','refund')),
  addr_line1 TEXT NOT NULL,
  addr_line2 TEXT,
  addr_city TEXT NOT NULL,
  addr_postcode TEXT NOT NULL,
  addr_outward TEXT NOT NULL,
  addr_lat REAL,
  addr_lng REAL,
  addr_notes TEXT,
  items_pence INTEGER NOT NULL,      -- current agreed items total (marked-up)
  fee_pence INTEGER NOT NULL,        -- shopping/delivery fee snapshot
  adjust_pence INTEGER NOT NULL DEFAULT 0, -- staff goodwill reductions (<= 0), each audited
  total_pence INTEGER NOT NULL,      -- items + fee + adjust, current agreed
  placed_total_pence INTEGER NOT NULL, -- what the customer agreed at checkout (immutable)
  paid_pence INTEGER NOT NULL DEFAULT 0,
  refunded_pence INTEGER NOT NULL DEFAULT 0,
  receipt_pence INTEGER,             -- actual till receipt total recorded by the shopper
  receipt_key TEXT,
  proof_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending_payment','placed','assigned','shopping','awaiting_substitution','purchased','en_route','delivered','cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','partially_refunded','refunded')),
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  placed_at INTEGER,
  delivered_at INTEGER
);
CREATE INDEX orders_customer ON orders(customer_id, created_at);
CREATE INDEX orders_driver ON orders(driver_id, status);
CREATE INDEX orders_status ON orders(status);
CREATE INDEX orders_slot ON orders(slot_date, slot_id);

CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  variant_id TEXT REFERENCES variants(id),
  name TEXT NOT NULL,                -- snapshots: never re-read from the catalogue
  variant_label TEXT,
  unit TEXT,
  image_key TEXT,
  qty INTEGER NOT NULL CHECK (qty >= 0),
  unit_cost_pence INTEGER NOT NULL,
  unit_price_pence INTEGER NOT NULL,
  ordered_name TEXT NOT NULL,        -- original line as agreed at checkout
  ordered_qty INTEGER NOT NULL,
  ordered_unit_price_pence INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','found','unavailable','substituted'))
);
CREATE INDEX order_items_order ON order_items(order_id);

CREATE TABLE substitutions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  kind TEXT NOT NULL CHECK (kind IN ('replacement','price_change')),
  name TEXT NOT NULL,
  variant_label TEXT,
  qty INTEGER NOT NULL CHECK (qty >= 1),
  unit_cost_pence INTEGER NOT NULL CHECK (unit_cost_pence > 0),
  unit_price_pence INTEGER NOT NULL,
  image_key TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected','expired','withdrawn')),
  proposed_by TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX subs_order ON substitutions(order_id, status);

CREATE TABLE order_offers (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  driver_id TEXT NOT NULL REFERENCES driver_profiles(user_id),
  status TEXT NOT NULL CHECK (status IN ('offered','accepted','declined','withdrawn')),
  offered_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  responded_at INTEGER
);
CREATE INDEX order_offers_driver ON order_offers(driver_id, status);
CREATE INDEX order_offers_order ON order_offers(order_id);

-- Driver compensation and reimbursement records (no balances are invented:
-- rows exist only when a configured rate applied or a real receipt was recorded).
CREATE TABLE driver_earnings (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL REFERENCES driver_profiles(user_id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  type TEXT NOT NULL CHECK (type IN ('fee','reimbursement')),
  amount_pence INTEGER NOT NULL CHECK (amount_pence >= 0),
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','settled')),
  settlement_ref TEXT,
  settled_by TEXT REFERENCES users(id),
  settled_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (order_id, type)
);

-- Shared operational records -------------------------------------------------
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,         -- booking | order | case | request
  entity_id TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id),
  type TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX events_entity ON events(entity_type, entity_id, created_at);

CREATE TABLE locations (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy REAL,
  recorded_at INTEGER NOT NULL,
  sharing INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (entity_type, entity_id)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  sender_id TEXT REFERENCES users(id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX messages_thread ON messages(entity_type, entity_id, created_at);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX notifications_user ON notifications(user_id, created_at);

CREATE TABLE support_cases (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  user_id TEXT REFERENCES users(id),
  contact_name TEXT,
  contact_email TEXT,
  entity_type TEXT,
  entity_id TEXT,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'support' CHECK (kind IN ('support','dispute')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved')),
  assigned_to TEXT REFERENCES users(id),
  resolution TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX cases_user ON support_cases(user_id);
CREATE INDEX cases_status ON support_cases(status);

CREATE TABLE custom_requests (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('service','product','other')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  postcode TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','info_requested','approved','declined')),
  decision_note TEXT,
  decided_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX requests_user ON custom_requests(user_id);

-- Money ------------------------------------------------------------------------
CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('booking','booking_adjustment','order','order_adjustment')),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('booking','order')),
  entity_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0), -- includes tip_pence
  tip_pence INTEGER NOT NULL DEFAULT 0 CHECK (tip_pence >= 0),
  currency TEXT NOT NULL DEFAULT 'gbp',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','expired')),
  refunded_pence INTEGER NOT NULL DEFAULT 0,
  disputed INTEGER NOT NULL DEFAULT 0,
  stripe_session_id TEXT UNIQUE,
  stripe_payment_intent TEXT,
  stripe_charge TEXT,
  meta TEXT,                         -- JSON context, e.g. the substitution this payment approves
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX payments_entity ON payments(entity_type, entity_id);
CREATE INDEX payments_intent ON payments(stripe_payment_intent);

CREATE TABLE refunds (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id),
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  idem_key TEXT NOT NULL UNIQUE,
  stripe_refund_id TEXT UNIQUE,
  error TEXT,
  created_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX refunds_payment ON refunds(payment_id);

CREATE TABLE transfers (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id),
  provider_id TEXT NOT NULL REFERENCES provider_profiles(user_id),
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
  reversed_pence INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,  -- each retry uses a fresh Stripe idempotency key
  stripe_transfer_id TEXT UNIQUE,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY,               -- Stripe event id: replayed deliveries are ignored
  type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- Append-only money ledger. `ref` is a unique reconciliation key that makes writes idempotent.
CREATE TABLE ledger (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('payment','refund','transfer','transfer_reversal','commission','retail_margin','retail_fee','receipt_cost','driver_fee','dispute')),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  amount_pence INTEGER NOT NULL,
  stripe_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX ledger_entity ON ledger(entity_type, entity_id);
CREATE INDEX ledger_created ON ledger(created_at);
