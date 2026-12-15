BEGIN;

-- customer_key identifies the customer, so multiple historical transactions
-- may intentionally share it after a confirmed customer merge.
ALTER TABLE public.historical_order_records
  DROP CONSTRAINT IF EXISTS historical_order_records_customer_key_key;

CREATE INDEX IF NOT EXISTS historical_order_records_customer_key_idx
  ON public.historical_order_records (customer_key);

-- The owner confirmed these two source rows belong to the same customer.
-- Preserve both transactions and all their original order data.
UPDATE public.historical_order_records AS duplicate_order
SET customer_key = canonical_order.customer_key
FROM public.historical_order_records AS canonical_order
WHERE duplicate_order.source_log_id = 'LOG-0028'
  AND lower(trim(duplicate_order.customer_name)) = 'gretchel oliveros'
  AND canonical_order.source_log_id = 'LOG-0010'
  AND lower(trim(canonical_order.customer_name)) = 'gretchel oliveros'
  AND duplicate_order.customer_key <> canonical_order.customer_key;

INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
VALUES ('0034', 'merge_confirmed_gretchel_oliveros_orders', ARRAY[]::text[])
ON CONFLICT (version) DO NOTHING;

COMMIT;
