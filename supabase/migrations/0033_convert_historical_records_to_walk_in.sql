BEGIN;

-- Keep historical transactions in their existing table so their source rows,
-- order references, dates, and payment data remain intact. The source marker is
-- the persisted record type; admin_walk_in_orders exposes converted rows using
-- the same shape as ordinary walk-in orders for listing and editing.
ALTER TABLE public.historical_order_records
  ADD COLUMN IF NOT EXISTS record_source TEXT NOT NULL DEFAULT 'historical'
    CHECK (record_source IN ('historical', 'walk-in')),
  ADD COLUMN IF NOT EXISTS walk_in_id UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS contact_number TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.historical_order_records
  DROP CONSTRAINT IF EXISTS historical_order_records_contact_number_check;
ALTER TABLE public.historical_order_records
  ADD CONSTRAINT historical_order_records_contact_number_check
    CHECK (contact_number = '' OR char_length(trim(contact_number)) BETWEEN 5 AND 40);
GRANT SELECT, UPDATE, DELETE ON public.historical_order_records TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS historical_order_records_walk_in_id_uidx
  ON public.historical_order_records (walk_in_id);
CREATE INDEX IF NOT EXISTS historical_order_records_source_date_idx
  ON public.historical_order_records (record_source, order_date DESC, source_log_id);

-- Type-only conversion: no transaction is copied, removed, repriced, or merged.
UPDATE public.historical_order_records
SET record_source = 'walk-in',
    status_updated_at = COALESCE(status_updated_at, order_date::timestamp AT TIME ZONE 'Asia/Manila'),
    completed_at = CASE
      WHEN order_status = 'Completed' THEN COALESCE(completed_at, order_date::timestamp AT TIME ZONE 'Asia/Manila')
      ELSE NULL
    END,
    updated_at = COALESCE(updated_at, created_at)
WHERE record_source = 'historical';

CREATE OR REPLACE FUNCTION public.set_converted_walk_in_order_timestamps()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  IF NEW.order_status IS DISTINCT FROM OLD.order_status THEN
    NEW.status_updated_at := NOW();
    NEW.completed_at := CASE WHEN NEW.order_status = 'Completed' THEN NOW() ELSE NULL END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS historical_order_records_walk_in_timestamps ON public.historical_order_records;
CREATE TRIGGER historical_order_records_walk_in_timestamps
  BEFORE UPDATE ON public.historical_order_records
  FOR EACH ROW
  WHEN (OLD.record_source = 'walk-in' AND NEW.record_source = 'walk-in')
  EXECUTE FUNCTION public.set_converted_walk_in_order_timestamps();

CREATE OR REPLACE VIEW public.admin_walk_in_orders AS
SELECT
  w.id,
  w.reference_code,
  w.customer_name,
  w.contact_number,
  w.product_service,
  w.quantity,
  w.total_amount,
  w.payment_status,
  w.order_date,
  w.completion_status,
  w.status_updated_at,
  w.completed_at,
  w.idempotency_key,
  w.created_by_admin_id,
  NULL::TEXT AS source_historical_log_id,
  w.created_at,
  w.updated_at
FROM public.walk_in_orders w
UNION ALL
SELECT
  h.walk_in_id AS id,
  h.reference_code,
  h.customer_name,
  h.contact_number,
  h.order_item AS product_service,
  h.quantity,
  h.total_amount,
  h.payment_status,
  h.order_date,
  h.order_status AS completion_status,
  COALESCE(h.status_updated_at, h.order_date::timestamp AT TIME ZONE 'Asia/Manila') AS status_updated_at,
  h.completed_at,
  h.walk_in_id AS idempotency_key,
  NULL::UUID AS created_by_admin_id,
  h.source_log_id AS source_historical_log_id,
  h.created_at,
  h.updated_at
FROM public.historical_order_records h
WHERE h.record_source = 'walk-in';

REVOKE ALL ON public.admin_walk_in_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_walk_in_orders TO service_role;
GRANT EXECUTE ON FUNCTION public.set_converted_walk_in_order_timestamps() TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
VALUES ('0033', 'convert_historical_records_to_walk_in', ARRAY[]::text[])
ON CONFLICT (version) DO NOTHING;

COMMIT;
