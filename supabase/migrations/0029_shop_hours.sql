-- Store one editable weekly shop schedule. The backend service role reads and
-- writes this row; admin clients never access the table directly.
CREATE TABLE IF NOT EXISTS public.shop_hours (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  timezone TEXT NOT NULL DEFAULT 'Asia/Manila' CHECK (timezone = 'Asia/Manila'),
  schedule JSONB NOT NULL DEFAULT '[
    {"day":"Monday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"},
    {"day":"Tuesday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"},
    {"day":"Wednesday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"},
    {"day":"Thursday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"},
    {"day":"Friday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"},
    {"day":"Saturday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"},
    {"day":"Sunday","isOpen":true,"openingTime":"07:00","closingTime":"20:00"}
  ]'::jsonb,
  updated_by_admin_id UUID REFERENCES public.admin_profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shop_hours_schedule_array CHECK (jsonb_typeof(schedule) = 'array' AND jsonb_array_length(schedule) = 7)
);

INSERT INTO public.shop_hours (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.shop_hours ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage shop hours" ON public.shop_hours;
CREATE POLICY "Admins manage shop hours"
  ON public.shop_hours FOR ALL
  TO authenticated
  USING (public.is_rjhub_admin())
  WITH CHECK (public.is_rjhub_admin());

GRANT ALL PRIVILEGES ON TABLE public.shop_hours TO service_role;
