-- Gear shop: each venue sells its own products; customers pay online and collect at the venue.

CREATE TABLE products (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id      uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(btrim(name)) > 0),
  description   text,
  category      text,
  price_minor   bigint NOT NULL CHECK (price_minor > 0),
  stock         integer NOT NULL DEFAULT 0 CHECK (stock >= 0),     -- units not yet promised to an order
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, name)
);
CREATE INDEX products_venue_idx ON products (venue_id) WHERE is_active;
CREATE TRIGGER products_set_updated_at BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- An order is for one venue. Stock is set aside when the order is placed and given back if it is
-- cancelled or never paid. The customer pays online, then shows pickup_code at the venue.
CREATE TABLE orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users(id),
  venue_id             uuid NOT NULL REFERENCES venues(id),
  currency             text NOT NULL REFERENCES currencies(code),
  total_minor          bigint NOT NULL CHECK (total_minor > 0),
  platform_fee_minor   bigint NOT NULL CHECK (platform_fee_minor >= 0),
  status               text NOT NULL DEFAULT 'PENDING_PAYMENT'
                         CHECK (status IN ('PENDING_PAYMENT','PAID','READY','COLLECTED','CANCELLED','EXPIRED')),
  pickup_code          text NOT NULL CHECK (pickup_code ~ '^[0-9]{6}$'),
  payment_expires_at   timestamptz NOT NULL,
  paid_at              timestamptz,
  ready_at             timestamptz,
  collected_at         timestamptz,
  cancelled_at         timestamptz,
  cancel_reason        text,
  refund_needed        boolean NOT NULL DEFAULT false,   -- cancelled after payment: the money still has to go back
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_fee_within_total CHECK (platform_fee_minor <= total_minor)
);
CREATE INDEX orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX orders_venue_idx ON orders (venue_id, status, created_at DESC);
CREATE INDEX orders_unpaid_idx ON orders (payment_expires_at) WHERE status = 'PENDING_PAYMENT';
CREATE TRIGGER orders_set_updated_at BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Name and price are copied at order time, so later edits to the product never change an old order.
CREATE TABLE order_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id          uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id        uuid NOT NULL REFERENCES products(id),
  product_name      text NOT NULL,
  unit_price_minor  bigint NOT NULL CHECK (unit_price_minor > 0),
  quantity          integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  UNIQUE (order_id, product_id)
);
