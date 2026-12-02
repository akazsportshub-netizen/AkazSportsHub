-- Card payment for gear-shop orders. Orders are paid by an immediate charge (no hold), and a paid order that is
-- cancelled has its payment refunded. Kept apart from the booking payment tables so split-pay escrow is untouched.
CREATE TABLE order_payments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id              uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider              text NOT NULL CHECK (provider IN ('tap','checkout','mock')),
  amount_minor          bigint NOT NULL CHECK (amount_minor > 0),
  currency              text NOT NULL REFERENCES currencies(code),
  status                text NOT NULL DEFAULT 'CREATED'
                          CHECK (status IN ('CREATED','CAPTURED','FAILED','REFUND_PENDING','REFUNDED')),
  provider_payment_id   text,
  provider_capture_id   text,
  provider_refund_id    text,
  provider_customer_id  text,
  checkout_url          text,
  failure_reason        text,
  needs_review          boolean NOT NULL DEFAULT false,   -- something odd happened; a person should look before money moves again
  captured_at           timestamptz,
  refunded_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_payments_order_idx ON order_payments (order_id, created_at DESC);
CREATE UNIQUE INDEX order_payments_provider_payment_key
  ON order_payments (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE INDEX order_payments_open_idx ON order_payments (status) WHERE status IN ('CAPTURED','REFUND_PENDING');
CREATE TRIGGER order_payments_set_updated_at BEFORE UPDATE ON order_payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE orders ADD COLUMN refunded_at timestamptz;   -- set when a cancelled order's payment has gone back to the customer
