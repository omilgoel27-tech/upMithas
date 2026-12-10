-- UP Mithas initial PostgreSQL schema.
-- Money is stored as integer paise (bigint). Times are timestamptz (UTC).
-- Status columns use CHECK constraints so invalid states cannot be stored.

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------- accounts

CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  email text NOT NULL CHECK (email = lower(email) AND char_length(email) <= 254),
  email_verified_at timestamptz,
  password_salt text,
  password_hash text,
  google_sub text UNIQUE,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'staff', 'admin')),
  customer_type text NOT NULL DEFAULT 'individual' CHECK (customer_type IN ('individual', 'business')),
  phone text NOT NULL DEFAULT '',
  company_name text NOT NULL DEFAULT '',
  gstin text NOT NULL DEFAULT '',
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((password_salt IS NULL) = (password_hash IS NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- One-time tokens for email verification and password reset (hashed).
CREATE TABLE auth_tokens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  token_hash text NOT NULL UNIQUE,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_tokens_user_purpose_idx ON auth_tokens (user_id, purpose);

CREATE TABLE addresses (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '',
  name text NOT NULL,
  phone text NOT NULL,
  line1 text NOT NULL,
  line2 text NOT NULL DEFAULT '',
  city text NOT NULL,
  state text NOT NULL,
  postal_code text NOT NULL CHECK (postal_code ~ '^[1-9][0-9]{5}$'),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX addresses_user_id_idx ON addresses (user_id);
CREATE UNIQUE INDEX addresses_one_default_per_user ON addresses (user_id) WHERE is_default;
CREATE TRIGGER addresses_updated_at BEFORE UPDATE ON addresses FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- catalogue

CREATE TABLE categories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER categories_updated_at BEFORE UPDATE ON categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE products (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL,
  category_id bigint REFERENCES categories (id) ON DELETE RESTRICT,
  short_description text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  -- Owner-supplied; empty until confirmed. Never invented.
  ingredients text NOT NULL DEFAULT '',
  hsn_code text NOT NULL DEFAULT '' CHECK (hsn_code = '' OR hsn_code ~ '^[0-9]{4,8}$'),
  gst_rate_bp integer CHECK (gst_rate_bp BETWEEN 0 AND 2800),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_category_id_idx ON products (category_id);
CREATE TRIGGER products_updated_at BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_images (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id bigint NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  url text NOT NULL,
  alt text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0
);
CREATE INDEX product_images_product_id_idx ON product_images (product_id);

CREATE TABLE product_variants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id bigint NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  sku text NOT NULL UNIQUE CHECK (sku ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 50),
  weight_grams integer NOT NULL CHECK (weight_grams > 0),
  price_paise bigint NOT NULL CHECK (price_paise > 0),
  mrp_paise bigint CHECK (mrp_paise IS NULL OR mrp_paise >= price_paise),
  -- Suggested starting price for wholesale quotations; quotes set the final price.
  wholesale_price_paise bigint CHECK (wholesale_price_paise IS NULL OR wholesale_price_paise > 0),
  max_per_order integer NOT NULL DEFAULT 99 CHECK (max_per_order > 0),
  cod_allowed boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, label)
);
CREATE TRIGGER product_variants_updated_at BEFORE UPDATE ON product_variants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One central stock record per variant, shared by retail and wholesale.
-- available = on_hand - reserved.
CREATE TABLE inventory (
  variant_id bigint PRIMARY KEY REFERENCES product_variants (id) ON DELETE CASCADE,
  on_hand integer NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  low_stock_threshold integer NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reserved <= on_hand)
);
CREATE TRIGGER inventory_updated_at BEFORE UPDATE ON inventory FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- wholesale

CREATE TABLE wholesale_enquiries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  name text NOT NULL,
  company text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL DEFAULT '',
  gstin text NOT NULL DEFAULT '',
  requirement text NOT NULL,
  message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_review', 'quoted', 'closed')),
  admin_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wholesale_enquiries_status_idx ON wholesale_enquiries (status, created_at);
CREATE TRIGGER wholesale_enquiries_updated_at BEFORE UPDATE ON wholesale_enquiries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE quotations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_number text NOT NULL UNIQUE,
  enquiry_id bigint REFERENCES wholesale_enquiries (id) ON DELETE SET NULL,
  user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  customer_email text NOT NULL,
  customer_name text NOT NULL,
  customer_phone text NOT NULL DEFAULT '',
  company_name text NOT NULL DEFAULT '',
  gstin text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')),
  valid_until timestamptz,
  payment_methods text[] NOT NULL DEFAULT ARRAY['razorpay', 'bank_transfer']
    CHECK (payment_methods <@ ARRAY['razorpay', 'bank_transfer'] AND cardinality(payment_methods) > 0),
  subtotal_paise bigint NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  shipping_paise bigint NOT NULL DEFAULT 0 CHECK (shipping_paise >= 0),
  total_paise bigint NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  notes text NOT NULL DEFAULT '',
  terms text NOT NULL DEFAULT '',
  created_by bigint REFERENCES users (id) ON DELETE SET NULL,
  sent_at timestamptz,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (total_paise = subtotal_paise + shipping_paise),
  CHECK (status = 'draft' OR valid_until IS NOT NULL)
);
CREATE INDEX quotations_user_id_idx ON quotations (user_id);
CREATE INDEX quotations_customer_email_idx ON quotations (customer_email);
CREATE TRIGGER quotations_updated_at BEFORE UPDATE ON quotations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE quotation_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quotation_id bigint NOT NULL REFERENCES quotations (id) ON DELETE CASCADE,
  variant_id bigint NOT NULL REFERENCES product_variants (id) ON DELETE RESTRICT,
  description text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  line_total_paise bigint NOT NULL,
  CHECK (line_total_paise = unit_price_paise * quantity)
);
CREATE INDEX quotation_items_quotation_id_idx ON quotation_items (quotation_id);

-- ---------------------------------------------------------------- orders

CREATE TABLE orders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_number text NOT NULL UNIQUE,
  user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('retail', 'wholesale')),
  quotation_id bigint UNIQUE REFERENCES quotations (id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN (
    'pending_payment', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned')),
  payment_method text NOT NULL CHECK (payment_method IN ('razorpay', 'cod', 'bank_transfer')),
  payment_status text NOT NULL CHECK (payment_status IN (
    'pending', 'paid', 'failed', 'cod_pending', 'refund_pending', 'partially_refunded', 'refunded', 'voided')),
  -- What this order currently holds in inventory.
  stock_state text NOT NULL CHECK (stock_state IN ('none', 'reserved', 'committed', 'released', 'returned')),
  reservation_expires_at timestamptz,
  customer_name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  shipping_address jsonb NOT NULL,
  billing_address jsonb NOT NULL,
  company_name text NOT NULL DEFAULT '',
  gstin text NOT NULL DEFAULT '',
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise >= 0),
  shipping_paise bigint NOT NULL DEFAULT 0 CHECK (shipping_paise >= 0),
  cod_fee_paise bigint NOT NULL DEFAULT 0 CHECK (cod_fee_paise >= 0),
  discount_paise bigint NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  -- GST contained in the prices, when rates are configured (informational).
  tax_paise bigint NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise bigint NOT NULL CHECK (total_paise > 0),
  amount_paid_paise bigint NOT NULL DEFAULT 0 CHECK (amount_paid_paise >= 0),
  amount_refunded_paise bigint NOT NULL DEFAULT 0 CHECK (amount_refunded_paise >= 0),
  customer_note text NOT NULL DEFAULT '',
  admin_note text NOT NULL DEFAULT '',
  cancel_reason text NOT NULL DEFAULT '',
  needs_attention boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  CHECK (total_paise = subtotal_paise + shipping_paise + cod_fee_paise - discount_paise),
  CHECK (amount_refunded_paise <= amount_paid_paise),
  CHECK (channel = 'wholesale' OR payment_method <> 'bank_transfer')
);
CREATE INDEX orders_user_id_idx ON orders (user_id, created_at DESC);
CREATE INDEX orders_status_idx ON orders (status, created_at DESC);
CREATE INDEX orders_reservation_idx ON orders (reservation_expires_at) WHERE stock_state = 'reserved';
CREATE TRIGGER orders_updated_at BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  variant_id bigint NOT NULL REFERENCES product_variants (id) ON DELETE RESTRICT,
  sku text NOT NULL,
  product_name text NOT NULL,
  variant_label text NOT NULL,
  hsn_code text NOT NULL DEFAULT '',
  gst_rate_bp integer,
  weight_grams integer NOT NULL,
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  line_total_paise bigint NOT NULL,
  CHECK (line_total_paise = unit_price_paise * quantity)
);
CREATE INDEX order_items_order_id_idx ON order_items (order_id);

-- Audit trail of everything that happens to an order.
CREATE TABLE order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  event text NOT NULL,
  from_status text,
  to_status text,
  actor_type text NOT NULL CHECK (actor_type IN ('customer', 'admin', 'system', 'webhook')),
  actor_user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_id_idx ON order_events (order_id, id);

CREATE TABLE inventory_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id bigint NOT NULL REFERENCES product_variants (id) ON DELETE CASCADE,
  on_hand_change integer NOT NULL,
  reserved_change integer NOT NULL,
  reason text NOT NULL CHECK (reason IN ('adjustment', 'reserve', 'release', 'commit', 'return', 'cancel')),
  order_id bigint REFERENCES orders (id) ON DELETE SET NULL,
  note text NOT NULL DEFAULT '',
  actor_user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inventory_movements_variant_idx ON inventory_movements (variant_id, id);

CREATE TABLE payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'cod', 'bank_transfer')),
  status text NOT NULL CHECK (status IN (
    'created', 'authorized', 'captured', 'failed', 'submitted', 'verified', 'rejected', 'collected')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  razorpay_order_id text UNIQUE,
  razorpay_payment_id text UNIQUE,
  method text NOT NULL DEFAULT '',
  bank_reference text NOT NULL DEFAULT '',
  error_code text NOT NULL DEFAULT '',
  error_description text NOT NULL DEFAULT '',
  verified_by bigint REFERENCES users (id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_order_id_idx ON payments (order_id);
CREATE TRIGGER payments_updated_at BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refunds (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  payment_id bigint REFERENCES payments (id) ON DELETE RESTRICT,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  method text NOT NULL CHECK (method IN ('razorpay', 'manual')),
  status text NOT NULL CHECK (status IN ('pending', 'processed', 'failed')),
  reason text NOT NULL DEFAULT '',
  razorpay_refund_id text UNIQUE,
  manual_reference text NOT NULL DEFAULT '',
  created_by bigint REFERENCES users (id) ON DELETE SET NULL,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_order_id_idx ON refunds (order_id);
CREATE TRIGGER refunds_updated_at BEFORE UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Every webhook is stored once (by provider event ID) before it is processed.
CREATE TABLE webhook_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error text NOT NULL DEFAULT '',
  UNIQUE (provider, event_id)
);

-- ---------------------------------------------------------------- shipping

CREATE TABLE shipments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  provider text NOT NULL,
  status text NOT NULL CHECK (status IN (
    'created', 'awb_assigned', 'pickup_scheduled', 'in_transit', 'out_for_delivery',
    'delivered', 'cancelled', 'rto', 'failed')),
  provider_order_id text NOT NULL DEFAULT '',
  provider_shipment_id text NOT NULL DEFAULT '',
  awb text UNIQUE,
  courier_name text NOT NULL DEFAULT '',
  tracking_url text NOT NULL DEFAULT '',
  label_url text NOT NULL DEFAULT '',
  weight_grams integer NOT NULL CHECK (weight_grams > 0),
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shipments_order_id_idx ON shipments (order_id);
CREATE UNIQUE INDEX shipments_one_active_per_order ON shipments (order_id)
  WHERE status NOT IN ('cancelled', 'failed');
CREATE TRIGGER shipments_updated_at BEFORE UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE shipment_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id bigint NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
  status text NOT NULL,
  description text NOT NULL DEFAULT '',
  location text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, dedupe_key)
);

-- ---------------------------------------------------------------- platform

-- Business settings editable by admins (GSTIN, FSSAI, contact, fees, ...).
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by bigint REFERENCES users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  to_email text NOT NULL,
  subject text NOT NULL,
  text_body text NOT NULL,
  template text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  send_after timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_outbox_pending_idx ON email_outbox (send_after) WHERE status = 'pending';

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id bigint REFERENCES users (id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL DEFAULT '',
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id);

CREATE SEQUENCE order_number_seq;
CREATE SEQUENCE quote_number_seq;
