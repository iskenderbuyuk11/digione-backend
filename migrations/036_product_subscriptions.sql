CREATE TABLE product_subscriptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES customers(id),
 product_id text NOT NULL,
 origin_item_id uuid NOT NULL REFERENCES order_items(id),
 seat integer NOT NULL CHECK(seat BETWEEN 1 AND 99),
 name text NOT NULL, image text NOT NULL DEFAULT '',
 variant_sku text NOT NULL DEFAULT '', variant_name text NOT NULL DEFAULT '',
 category_id text NOT NULL,
 duration integer NOT NULL CHECK(duration BETWEEN 1 AND 3650),
 duration_unit text NOT NULL CHECK(duration_unit IN ('day','week','month','year')),
 renewal_cents integer NOT NULL CHECK(renewal_cents > 0),
 auto_renew_available boolean NOT NULL DEFAULT false,
 expiry_action text NOT NULL CHECK(expiry_action IN ('expired','suspended')),
 started_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','cancelled')),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(origin_item_id,seat), CHECK(expires_at > started_at)
);
CREATE INDEX product_subscriptions_customer ON product_subscriptions(customer_id,expires_at DESC);
CREATE INDEX product_subscriptions_expiry ON product_subscriptions(expires_at);
ALTER TABLE order_items ADD COLUMN subscription_plan jsonb;
ALTER TABLE orders ADD COLUMN renewal_subscription_id uuid REFERENCES product_subscriptions(id);
CREATE UNIQUE INDEX product_subscriptions_pending_renewal ON orders(renewal_subscription_id)
 WHERE renewal_subscription_id IS NOT NULL AND status='pending' AND payment_status='unpaid';
CREATE TABLE product_subscription_periods (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 subscription_id uuid NOT NULL REFERENCES product_subscriptions(id),
 order_id uuid NOT NULL REFERENCES orders(id),
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), refunded_at timestamptz,
 UNIQUE(subscription_id,order_id), CHECK(ends_at > starts_at)
);
UPDATE roles SET permissions=jsonb_set(permissions,'{product-subscriptions}','["read","update"]'::jsonb)
 WHERE id='administrator' AND NOT permissions ? 'product-subscriptions';
