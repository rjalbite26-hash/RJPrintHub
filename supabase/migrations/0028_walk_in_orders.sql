-- Separate walk-in transactions from online customer accounts and inquiries.
CREATE SEQUENCE IF NOT EXISTS public.walk_in_order_reference_seq;

CREATE TABLE IF NOT EXISTS public.walk_in_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code TEXT NOT NULL UNIQUE DEFAULT (
    'WI-' || to_char(CURRENT_DATE, 'YYYY') || '-' || nextval('public.walk_in_order_reference_seq')::TEXT
  ),
  customer_name TEXT NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 2 AND 100),
  contact_number TEXT NOT NULL CHECK (char_length(trim(contact_number)) BETWEEN 5 AND 40),
  product_service TEXT NOT NULL CHECK (char_length(trim(product_service)) BETWEEN 2 AND 160),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  total_amount NUMERIC(12, 2) NOT NULL CHECK (total_amount >= 0),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('Paid', 'Unpaid', 'Partially Paid')),
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  completion_status TEXT NOT NULL DEFAULT 'Pending'
    CHECK (completion_status IN ('Pending', 'In Progress', 'Completed')),
  status_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  idempotency_key UUID NOT NULL UNIQUE,
  created_by_admin_id UUID NOT NULL REFERENCES public.admin_profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS walk_in_orders_order_date_idx
  ON public.walk_in_orders (order_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS walk_in_orders_completion_status_idx
  ON public.walk_in_orders (completion_status, order_date DESC);
CREATE INDEX IF NOT EXISTS walk_in_orders_payment_status_idx
  ON public.walk_in_orders (payment_status, order_date DESC);
CREATE INDEX IF NOT EXISTS walk_in_orders_completed_at_idx
  ON public.walk_in_orders (completed_at DESC)
  WHERE completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS walk_in_orders_customer_search_idx
  ON public.walk_in_orders (lower(customer_name), contact_number);

ALTER TABLE public.walk_in_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage walk-in orders" ON public.walk_in_orders;
CREATE POLICY "Admins manage walk-in orders"
  ON public.walk_in_orders FOR ALL
  TO authenticated
  USING (public.is_rjhub_admin())
  WITH CHECK (public.is_rjhub_admin());

CREATE OR REPLACE FUNCTION public.set_walk_in_order_timestamps()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  IF TG_OP = 'INSERT' THEN
    NEW.status_updated_at := NOW();
    IF NEW.completion_status = 'Completed' AND NEW.completed_at IS NULL THEN
      NEW.completed_at := NOW();
    END IF;
  ELSIF NEW.completion_status IS DISTINCT FROM OLD.completion_status THEN
    NEW.status_updated_at := NOW();
    NEW.completed_at := CASE WHEN NEW.completion_status = 'Completed' THEN NOW() ELSE NULL END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS walk_in_orders_set_timestamps ON public.walk_in_orders;
CREATE TRIGGER walk_in_orders_set_timestamps
  BEFORE INSERT OR UPDATE ON public.walk_in_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_walk_in_order_timestamps();

GRANT ALL PRIVILEGES ON TABLE public.walk_in_orders TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.walk_in_order_reference_seq TO service_role;
GRANT EXECUTE ON FUNCTION public.set_walk_in_order_timestamps() TO service_role;
