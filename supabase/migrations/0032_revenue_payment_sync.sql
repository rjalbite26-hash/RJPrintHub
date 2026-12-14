-- Normalize paid/refunded amounts per synchronized order so every admin view
-- uses one revenue amount and an import can never add revenue twice.
CREATE TABLE IF NOT EXISTS public.order_payment_records (
  transaction_id TEXT PRIMARY KEY CHECK (char_length(trim(transaction_id)) BETWEEN 1 AND 200),
  paid_amount NUMERIC(12, 2) NOT NULL CHECK (paid_amount >= 0),
  refunded_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0 AND refunded_amount <= paid_amount),
  -- This is the remaining non-refundable amount retained after refunds.
  non_refundable_amount NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (non_refundable_amount >= 0 AND non_refundable_amount <= paid_amount - refunded_amount),
  record_origin TEXT NOT NULL CHECK (record_origin IN ('recorded', 'legacy_assumed')),
  updated_by_admin_id UUID REFERENCES public.admin_profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS order_payment_records_origin_idx
  ON public.order_payment_records (record_origin, updated_at DESC);

ALTER TABLE public.order_payment_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_payment_records FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.order_payment_records TO service_role;

-- Keep the original normalized transaction view as a stable source of order
-- identity and saved order totals. The migration is safe to re-run.
DO $$
BEGIN
  IF to_regclass('public.admin_order_transactions_pre_revenue') IS NULL THEN
    ALTER VIEW public.admin_order_transactions RENAME TO admin_order_transactions_pre_revenue;
  END IF;
END;
$$;

REVOKE ALL ON public.admin_order_transactions_pre_revenue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_order_transactions_pre_revenue TO service_role;

-- Completed imported history has no payment ledger, but the user confirmed
-- these saved historical totals represent settled transactions. Insert only
-- when no payment record already exists; the transaction ID is unique.
INSERT INTO public.order_payment_records (transaction_id, paid_amount, record_origin)
SELECT t.id, t.total_amount, 'legacy_assumed'
FROM public.admin_order_transactions_pre_revenue t
WHERE t.source IN ('historical', 'legacy')
  AND t.order_status = 'Completed'
  AND t.total_amount IS NOT NULL
  AND t.total_amount > 0
  AND t.paid_amount IS NULL
ON CONFLICT (transaction_id) DO NOTHING;

CREATE OR REPLACE VIEW public.admin_order_transactions AS
SELECT
  t.id,
  t.source,
  t.customer_id,
  t.customer_key,
  t.customer_name,
  t.contact_info,
  t.customer_email,
  t.service_id,
  t.reference_code,
  t.order_item,
  t.quantity,
  t.total_amount,
  CASE
    WHEN p.record_origin = 'legacy_assumed' AND t.order_status <> 'Completed' THEN 'Unpaid'::text
    WHEN p.transaction_id IS NULL AND t.source IN ('historical', 'legacy') AND t.order_status = 'Completed' AND t.total_amount > 0 AND t.paid_amount IS NULL THEN 'Paid'::text
    WHEN p.transaction_id IS NULL THEN t.payment_status
    WHEN p.paid_amount <= p.refunded_amount THEN 'Unpaid'::text
    WHEN t.total_amount IS NOT NULL AND COALESCE(p.paid_amount, t.paid_amount) - COALESCE(p.refunded_amount, 0::numeric) >= t.total_amount THEN 'Paid'::text
    ELSE 'Partially Paid'::text
  END AS payment_status,
  CASE
    WHEN p.record_origin = 'legacy_assumed' AND t.order_status <> 'Completed' THEN NULL::numeric
    WHEN p.transaction_id IS NULL AND t.source IN ('historical', 'legacy') AND t.order_status = 'Completed' AND t.total_amount > 0 AND t.paid_amount IS NULL THEN t.total_amount
    ELSE COALESCE(p.paid_amount, t.paid_amount)
  END AS paid_amount,
  t.order_status,
  t.order_date,
  t.status_updated_at,
  t.completed_at,
  t.created_at,
  COALESCE(p.refunded_amount, 0::numeric) AS refunded_amount,
  COALESCE(p.non_refundable_amount, 0::numeric) AS non_refundable_amount,
  CASE
    WHEN p.record_origin = 'legacy_assumed' AND t.order_status <> 'Completed' THEN NULL::text
    WHEN p.transaction_id IS NULL AND t.source IN ('historical', 'legacy') AND t.order_status = 'Completed' AND t.total_amount > 0 AND t.paid_amount IS NULL THEN 'legacy_assumed'::text
    ELSE COALESCE(p.record_origin, CASE WHEN t.paid_amount IS NOT NULL THEN 'recorded'::text ELSE NULL::text END)
  END AS payment_source,
  CASE
    WHEN t.order_status = 'Cancelled'
      THEN COALESCE(p.non_refundable_amount, 0::numeric)
    WHEN p.record_origin = 'legacy_assumed' AND t.order_status <> 'Completed'
      THEN 0::numeric
    WHEN p.transaction_id IS NULL AND t.source IN ('historical', 'legacy') AND t.order_status = 'Completed' AND t.total_amount > 0 AND t.paid_amount IS NULL
      THEN COALESCE(t.total_amount, 0::numeric)
    ELSE GREATEST(COALESCE(p.paid_amount, t.paid_amount, 0::numeric) - COALESCE(p.refunded_amount, 0::numeric), 0::numeric)
  END AS revenue_amount
FROM public.admin_order_transactions_pre_revenue t
LEFT JOIN public.order_payment_records p ON p.transaction_id = t.id;

REVOKE ALL ON public.admin_order_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_order_transactions TO service_role;
