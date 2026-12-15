-- Persist the historical order rows that used to be hard-coded in the Logs UI.
-- No contact details or payment records existed for these rows, so keep each
-- legacy source row isolated and leave its paid amount unknown.
-- The API already reads and writes this field for online order requests; add it
-- idempotently for databases that were created before that field was deployed.
ALTER TABLE public.inquiries
  ADD COLUMN IF NOT EXISTS order_item TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.historical_order_records (
  source_log_id TEXT PRIMARY KEY,
  reference_code TEXT NOT NULL UNIQUE,
  customer_key TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 2 AND 100),
  order_item TEXT NOT NULL CHECK (char_length(trim(order_item)) BETWEEN 1 AND 200),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  total_amount NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL CHECK (order_status IN ('Pending', 'In Progress', 'Completed', 'Cancelled')),
  payment_status TEXT CHECK (payment_status IN ('Paid', 'Unpaid', 'Partially Paid')),
  paid_amount NUMERIC(12,2) CHECK (paid_amount IS NULL OR paid_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS historical_order_records_order_date_idx
  ON public.historical_order_records (order_date DESC, source_log_id);
ALTER TABLE public.historical_order_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.historical_order_records FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.historical_order_records TO service_role;

INSERT INTO public.historical_order_records
  (source_log_id, reference_code, customer_key, customer_name, order_item, quantity, total_amount, order_date, order_status, payment_status, paid_amount)
VALUES
  ('LOG-0001', 'LOG-0001', 'legacy:LOG-0001', 'Lyn Gonzaga', 'A4 Sintra Box', 2, 400, '2026-09-20', 'Completed', NULL, NULL),
  ('LOG-0002', 'LOG-0002', 'legacy:LOG-0002', 'Cherylen Yana', 'KeyChain', 15, 640, '2026-09-20', 'Completed', NULL, NULL),
  ('LOG-0003', 'LOG-0003', 'legacy:LOG-0003', 'Analou Donaire', 'A4 Sintra Box', 1, 200, '2026-09-22', 'Completed', NULL, NULL),
  ('LOG-0004', 'LOG-0004', 'legacy:LOG-0004', 'Melanie Albite', 'A4 Sintra Box', 3, 600, '2026-09-23', 'Completed', NULL, NULL),
  ('LOG-0005', 'LOG-0005', 'legacy:LOG-0005', 'Leonora Abo-abo', 'A4 Sintra Flat', 1, 100, '2026-09-24', 'Completed', NULL, NULL),
  ('LOG-0006', 'LOG-0006', 'legacy:LOG-0006', 'Lyn Gonzaga', 'A3 Sintra Box', 1, 380, '2026-09-24', 'Completed', NULL, NULL),
  ('LOG-0007', 'LOG-0007', 'legacy:LOG-0007', 'Joy Arangues', 'A4 Sintra Box', 1, 200, '2026-09-26', 'Completed', NULL, NULL),
  ('LOG-0008', 'LOG-0008', 'legacy:LOG-0008', 'Charlene Diapolet', 'Ref magnet - Acrylic', 10, 540, '2026-09-26', 'Completed', NULL, NULL),
  ('LOG-0009', 'LOG-0009', 'legacy:LOG-0009', 'Jeralyn Amante', 'A4 Sintra Box', 3, 600, '2026-09-27', 'Completed', NULL, NULL),
  ('LOG-0010', 'LOG-0010', 'legacy:LOG-0010', 'Gretchel Oliveros', 'A4 Sintra Box', 3, 600, '2026-09-29', 'Completed', NULL, NULL),
  ('LOG-0011', 'LOG-0011', 'legacy:LOG-0011', 'Jeany Baring', 'Sintra Trophy', 5, 1000, '2026-09-30', 'Completed', NULL, NULL),
  ('LOG-0012', 'LOG-0012', 'legacy:LOG-0012', 'Mae Quipao', 'KeyChain', 10, 400, '2026-10-01', 'Completed', NULL, NULL),
  ('LOG-0013', 'LOG-0013', 'legacy:LOG-0013', 'Mailyn Manlangit', 'A4 Sintra Box', 2, 400, '2026-10-01', 'Completed', NULL, NULL),
  ('LOG-0014', 'LOG-0014', 'legacy:LOG-0014', 'Ema Salelen', 'A4 Sintra Box', 4, 800, '2026-10-03', 'Completed', NULL, NULL),
  ('LOG-0015', 'LOG-0015', 'legacy:LOG-0015', 'Renaliza Plazo', 'A3', 2, 760, '2026-10-03', 'Completed', NULL, NULL),
  ('LOG-0016', 'LOG-0016', 'legacy:LOG-0016', 'Novelyn Albite', 'Frosted Mug', 12, 1680, '2026-10-05', 'Completed', NULL, NULL),
  ('LOG-0017', 'LOG-0017', 'legacy:LOG-0017', 'Anna Punayan', 'Mug with Box', 2, 300, '2026-10-06', 'Completed', NULL, NULL),
  ('LOG-0018', 'LOG-0018', 'legacy:LOG-0018', 'Joy Laconsay', 'Mug with Box', 6, 900, '2026-10-06', 'Completed', NULL, NULL),
  ('LOG-0019', 'LOG-0019', 'legacy:LOG-0019', 'Teoby Maningo', 'Ref magnet - Ordinary', 10, 350, '2026-10-06', 'Completed', NULL, NULL),
  ('LOG-0020', 'LOG-0020', 'legacy:LOG-0020', 'Felia Abo-abo', 'Ref magnet - Ordinary', 10, 350, '2026-10-06', 'Completed', NULL, NULL),
  ('LOG-0021', 'LOG-0021', 'legacy:LOG-0021', 'Kristine Guerera', 'Ref magnet - Acrylic', 5, 270, '2026-10-06', 'Completed', NULL, NULL),
  ('LOG-0022', 'LOG-0022', 'legacy:LOG-0022', 'Eleneth Alamada', 'Ref magnet - Ordinary', 8, 280, '2026-10-06', 'Completed', NULL, NULL),
  ('LOG-0023', 'LOG-0023', 'legacy:LOG-0023', 'Mailyn Manlangit', 'A3 Sintra Box', 1, 380, '2026-10-08', 'Completed', NULL, NULL),
  ('LOG-0024', 'LOG-0024', 'legacy:LOG-0024', 'Joan Ricarte', 'A3 Sintra Box', 1, 380, '2026-10-08', 'Completed', NULL, NULL),
  ('LOG-0025', 'LOG-0025', 'legacy:LOG-0025', 'Jazyl Campila', 'Calendar', 2, 240, '2026-10-09', 'Completed', NULL, NULL),
  ('LOG-0026', 'LOG-0026', 'legacy:LOG-0026', 'Mary Jean Binaoja', 'A4 Sintra Box', 1, 200, '2026-10-10', 'Completed', NULL, NULL),
  ('LOG-0027', 'LOG-0027', 'legacy:LOG-0027', 'Ruderick Soriano', 'Calendar', 2, 240, '2026-10-12', 'Completed', NULL, NULL),
  ('LOG-0028', 'LOG-0028', 'legacy:LOG-0028', 'Gretchel Oliveros', 'Calendar', 2, 240, '2026-10-12', 'Completed', NULL, NULL),
  ('LOG-0029', 'LOG-0029', 'legacy:LOG-0029', 'Vannesa Orillano', 'Calendar', 5, 600, '2026-10-12', 'Completed', NULL, NULL),
  ('LOG-0030', 'LOG-0030', 'legacy:LOG-0030', 'Geng Gonzaga', 'Calendar', 1, 120, '2026-10-13', 'Completed', NULL, NULL),
  ('LOG-0031', 'LOG-0031', 'legacy:LOG-0031', 'Vanessa Palomar', 'Calendar', 1, 120, '2026-10-13', 'Completed', NULL, NULL),
  ('LOG-0032', 'LOG-0032', 'legacy:LOG-0032', 'Daisy Duay', 'Souvenir', 1, 120, '2026-10-14', 'Completed', NULL, NULL),
  ('LOG-0033', 'LOG-0033', 'legacy:LOG-0033', 'Gerilyn Ratonel', 'Calendar', 1, 120, '2026-10-15', 'Completed', NULL, NULL),
  ('LOG-0034', 'LOG-0034', 'legacy:LOG-0034', 'Vanessa Palomar', 'Calendar', 2, 240, '2026-10-16', 'Completed', NULL, NULL),
  ('LOG-0035', 'LOG-0035', 'legacy:LOG-0035', 'Marly Lumacad', 'Calendar', 1, 120, '2026-10-18', 'Completed', NULL, NULL),
  ('LOG-0036', 'LOG-0036', 'legacy:LOG-0036', 'Zyl Cat''s', 'Calendar', 2, 240, '2026-10-21', 'Completed', NULL, NULL),
  ('LOG-0037', 'LOG-0037', 'legacy:LOG-0037', 'Myra Dionela', 'Calendar', 2, 240, '2026-10-21', 'Completed', NULL, NULL),
  ('LOG-0038', 'LOG-0038', 'legacy:LOG-0038', 'Amy Villarin', 'Calendar', 1, 120, '2026-10-23', 'Completed', NULL, NULL),
  ('LOG-0039', 'LOG-0039', 'legacy:LOG-0039', 'Emmy Burlat', 'A3 Sintra', 1, 120, '2026-10-23', 'Completed', NULL, NULL),
  ('LOG-0040', 'LOG-0040', 'legacy:LOG-0040', 'Erica Onio', 'A4 Sintra', 1, 120, '2026-10-26', 'Completed', NULL, NULL),
  ('LOG-0041', 'LOG-0041', 'legacy:LOG-0041', 'Grace Alcala Cabanilla', 'Calendar', 1, 120, '2026-10-27', 'Completed', NULL, NULL),
  ('LOG-0042', 'LOG-0042', 'legacy:LOG-0042', 'Cherylen Yana', 'Calendar', 1, 120, '2026-10-27', 'Completed', NULL, NULL),
  ('LOG-0043', 'LOG-0043', 'legacy:LOG-0043', 'Gillian Grace', 'Ref magnet - Acrylic', 10, 540, '2026-11-01', 'Completed', NULL, NULL),
  ('LOG-0044', 'LOG-0044', 'legacy:LOG-0044', 'Novelyn Albite', 'A4 Sintra Box', 1, 120, '2026-11-01', 'Completed', NULL, NULL),
  ('LOG-0045', 'LOG-0045', 'legacy:LOG-0045', 'Leonila Vitualla', 'Calendar', 1, 120, '2026-11-03', 'Completed', NULL, NULL),
  ('LOG-0046', 'LOG-0046', 'legacy:LOG-0046', 'Charlene Diapolet', 'Ref magnet - Acrylic', 10, 540, '2026-11-04', 'Completed', NULL, NULL),
  ('LOG-0047', 'LOG-0047', 'legacy:LOG-0047', 'Jay Irish Z. Ramiso-Baro', 'Sintra Plaque', 5, 750, '2026-11-05', 'Completed', NULL, NULL),
  ('LOG-0048', 'LOG-0048', 'legacy:LOG-0048', 'Geraldine Soriano', 'Engraved Hair Brush', 1, 150, '2026-11-11', 'Completed', NULL, NULL),
  ('LOG-0049', 'LOG-0049', 'legacy:LOG-0049', 'Merry Caralde', 'Engraved Hair Brush', 1, 150, '2026-11-11', 'Completed', NULL, NULL),
  ('LOG-0050', 'LOG-0050', 'legacy:LOG-0050', 'Melanie Albite', 'Engraved Hair Brush', 1, 150, '2026-11-12', 'Completed', NULL, NULL),
  ('LOG-0051', 'LOG-0051', 'legacy:LOG-0051', 'Aisa Burlat', 'Engraved Hair Brush', 1, 150, '2026-11-12', 'Completed', NULL, NULL),
  ('LOG-0052', 'LOG-0052', 'legacy:LOG-0052', 'Mhevie Tadiamon', 'Engraved Hair Brush', 1, 150, '2026-11-12', 'Completed', NULL, NULL),
  ('LOG-0053', 'LOG-0053', 'legacy:LOG-0053', 'Janice Kent', 'Engraved Hair Brush', 1, 150, '2026-11-13', 'Completed', NULL, NULL),
  ('LOG-0054', 'LOG-0054', 'legacy:LOG-0054', 'Chenn Cubio', 'Engraved Hair Brush', 1, 150, '2026-11-13', 'Completed', NULL, NULL),
  ('LOG-0055', 'LOG-0055', 'legacy:LOG-0055', 'Cesyl Gonzaga', 'Engraved Hair Brush', 1, 150, '2026-11-13', 'Completed', NULL, NULL),
  ('LOG-0056', 'LOG-0056', 'legacy:LOG-0056', 'Jhing Jing', 'Engraved Hair Brush', 1, 150, '2026-11-13', 'Completed', NULL, NULL),
  ('LOG-0057', 'LOG-0057', 'legacy:LOG-0057', 'Jhoy Jumantoc', 'Engraved Hair Brush', 1, 150, '2026-11-13', 'Completed', NULL, NULL),
  ('LOG-0058', 'LOG-0058', 'legacy:LOG-0058', 'Jenepher Majadas', 'Engraved Hair Brush', 1, 150, '2026-11-13', 'Completed', NULL, NULL)
ON CONFLICT (source_log_id) DO NOTHING;

-- Backfill only uniquely matched customer relationships using email or phone.
-- Name-only matches are deliberately not used.
WITH inquiry_identity AS (
  SELECT i.id,
    lower(coalesce(nullif(trim(i.customer_email), ''), substring(i.customer_contact_snapshot from '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'))) AS email,
    right(regexp_replace(coalesce(substring(i.customer_contact_snapshot from '(\+?63|0)?[ -]?9[0-9][0-9 -]{8,12}'), ''), '\D', '', 'g'), 10) AS phone
  FROM public.inquiries i
  WHERE i.customer_id IS NULL AND i.service_id <> 'General Inquiry'
), customer_identity AS (
  SELECT c.id,
    lower(coalesce(max(nullif(trim(a.email), '')), substring(c.contact_info from '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'))) AS email,
    right(regexp_replace(coalesce(max(nullif(trim(a.phone_number), '')), substring(c.contact_info from '(\+?63|0)?[ -]?9[0-9][0-9 -]{8,12}'), ''), '\D', '', 'g'), 10) AS phone
  FROM public.customers c
  LEFT JOIN public.customer_accounts a ON a.customer_id = c.id
  GROUP BY c.id, c.contact_info
), candidates AS (
  SELECT ii.id AS inquiry_id, ci.id AS customer_id
  FROM inquiry_identity ii
  JOIN customer_identity ci ON
    (ii.email IS NOT NULL AND ci.email = ii.email)
    OR (length(ii.phone) = 10 AND ci.phone = ii.phone
      AND (ii.email IS NULL OR ci.email IS NULL OR ci.email = ii.email))
), unique_matches AS (
  SELECT inquiry_id, min(customer_id::text)::uuid AS customer_id
  FROM candidates
  GROUP BY inquiry_id
  HAVING count(DISTINCT customer_id) = 1
)
UPDATE public.inquiries i
SET customer_id = matches.customer_id
FROM unique_matches matches
WHERE i.id = matches.inquiry_id AND i.customer_id IS NULL;

-- Replace the raw transaction source underneath the existing revenue-aware
-- admin_order_transactions view. That outer view adds refunded, retained,
-- payment-source, and revenue columns and must keep its existing shape.
CREATE OR REPLACE VIEW public.admin_order_transactions_pre_revenue AS
WITH customer_identity AS (
  SELECT c.id,
    lower(coalesce(max(nullif(trim(a.email), '')), substring(c.contact_info from '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'))) AS email,
    right(regexp_replace(coalesce(max(nullif(trim(a.phone_number), '')), substring(c.contact_info from '(\+?63|0)?[ -]?9[0-9][0-9 -]{8,12}'), ''), '\D', '', 'g'), 10) AS phone
  FROM public.customers c
  LEFT JOIN public.customer_accounts a ON a.customer_id = c.id
  GROUP BY c.id, c.contact_info
), unique_email AS (
  SELECT email, min(id::text)::uuid AS customer_id FROM customer_identity
  WHERE email IS NOT NULL GROUP BY email HAVING count(DISTINCT id) = 1
), unique_phone AS (
  SELECT phone, min(id::text)::uuid AS customer_id, min(email) AS email FROM customer_identity
  WHERE length(phone) = 10 GROUP BY phone HAVING count(DISTINCT id) = 1
), inquiry_rows AS (
  SELECT
    'online:' || i.id::text AS id,
    'online'::text AS source,
    coalesce(i.customer_id, account.customer_id, by_email.customer_id, by_phone.customer_id) AS customer_id,
    coalesce('customer:' || coalesce(i.customer_id, account.customer_id, by_email.customer_id, by_phone.customer_id)::text,
      CASE WHEN email.value IS NOT NULL THEN 'email:' || email.value
           WHEN length(phone.value) = 10 THEN 'phone:' || phone.value
           ELSE 'inquiry:' || i.id::text END) AS customer_key,
    i.customer_name_snapshot AS customer_name,
    coalesce(nullif(account.phone_number, ''), i.customer_contact_snapshot, '') AS contact_info,
    coalesce(lower(account.email), email.value) AS customer_email,
    i.service_id AS service_id,
    i.reference_code,
    coalesce(nullif(i.order_item, ''), i.service_id) AS order_item,
    coalesce(i.quantity, 1)::integer AS quantity,
    i.total_price AS total_amount,
    NULL::text AS payment_status,
    NULL::numeric AS paid_amount,
    CASE i.status WHEN 'Answered' THEN 'In Progress' ELSE i.status::text END AS order_status,
    i.submitted_at AS order_date,
    i.updated_at AS status_updated_at,
    i.completed_at,
    i.submitted_at AS created_at
  FROM public.inquiries i
  LEFT JOIN LATERAL (
    SELECT lower(coalesce(nullif(trim(i.customer_email), ''), substring(i.customer_contact_snapshot from '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'))) AS value
  ) email ON TRUE
  LEFT JOIN LATERAL (
    SELECT a.customer_id, a.email, a.phone_number
    FROM public.customer_accounts a
    WHERE (email.value IS NOT NULL AND lower(a.email) = email.value)
      OR (i.customer_id IS NOT NULL AND a.customer_id = i.customer_id)
    ORDER BY CASE WHEN email.value IS NOT NULL AND lower(a.email) = email.value THEN 0 ELSE 1 END, a.created_at ASC
    LIMIT 1
  ) account ON TRUE
  LEFT JOIN LATERAL (
    SELECT right(regexp_replace(coalesce(substring(coalesce(nullif(account.phone_number, ''), i.customer_contact_snapshot) from '(\+?63|0)?[ -]?9[0-9][0-9 -]{8,12}'), ''), '\D', '', 'g'), 10) AS value
  ) phone ON TRUE
  LEFT JOIN unique_email by_email ON by_email.email = email.value
  LEFT JOIN unique_phone by_phone ON length(phone.value) = 10 AND by_phone.phone = phone.value
    AND (email.value IS NULL OR by_phone.email IS NULL OR by_phone.email = email.value)
  WHERE i.service_id <> 'General Inquiry'
), legacy_customer_rows AS (
  SELECT
    'legacy:' || c.id::text AS id,
    'legacy'::text AS source,
    c.id AS customer_id,
    'customer:' || c.id::text AS customer_key,
    c.full_name AS customer_name,
    c.contact_info,
    coalesce(account.email, substring(c.contact_info from '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')) AS customer_email,
    NULL::text AS service_id,
    'CL-' || upper(left(replace(c.id::text, '-', ''), 6)) AS reference_code,
    coalesce(nullif(c.order_item, ''), 'Legacy customer order') AS order_item,
    coalesce(c.quantity, 1)::integer AS quantity,
    c.total_price AS total_amount,
    NULL::text AS payment_status,
    NULL::numeric AS paid_amount,
    CASE c.order_status WHEN 'Done' THEN 'Completed' WHEN 'In Progress' THEN 'In Progress' WHEN 'Cancelled' THEN 'Cancelled' ELSE 'Pending' END AS order_status,
    c.order_date::timestamp AT TIME ZONE 'Asia/Manila' AS order_date,
    coalesce(c.status_updated_at, c.updated_at) AS status_updated_at,
    CASE WHEN c.order_status = 'Done' THEN coalesce(c.status_updated_at, c.updated_at) ELSE NULL END AS completed_at,
    c.created_at
  FROM public.customers c
  LEFT JOIN LATERAL (
    SELECT a.email FROM public.customer_accounts a WHERE a.customer_id = c.id ORDER BY a.created_at ASC LIMIT 1
  ) account ON TRUE
  WHERE NOT EXISTS (SELECT 1 FROM public.inquiries i WHERE i.customer_id = c.id AND i.service_id <> 'General Inquiry')
), walk_in_rows AS (
  SELECT
    'walk-in:' || w.id::text AS id,
    'walk-in'::text AS source,
    by_phone.customer_id,
    coalesce('customer:' || by_phone.customer_id::text, 'phone:' || phone.value) AS customer_key,
    w.customer_name,
    w.contact_number AS contact_info,
    NULL::text AS customer_email,
    NULL::text AS service_id,
    w.reference_code,
    w.product_service AS order_item,
    w.quantity,
    w.total_amount,
    w.payment_status,
    CASE WHEN w.payment_status = 'Paid' THEN w.total_amount ELSE NULL END AS paid_amount,
    w.completion_status AS order_status,
    w.order_date::timestamp AT TIME ZONE 'Asia/Manila' AS order_date,
    w.status_updated_at,
    w.completed_at,
    w.created_at
  FROM public.walk_in_orders w
  LEFT JOIN LATERAL (
    SELECT right(regexp_replace(coalesce(substring(w.contact_number from '(\+?63|0)?[ -]?9[0-9][0-9 -]{8,12}'), ''), '\D', '', 'g'), 10) AS value
  ) phone ON TRUE
  LEFT JOIN unique_phone by_phone ON length(phone.value) = 10 AND by_phone.phone = phone.value
), historical_rows AS (
  SELECT
    'historical:' || h.source_log_id AS id,
    'historical'::text AS source,
    NULL::uuid AS customer_id,
    h.customer_key,
    h.customer_name,
    ''::text AS contact_info,
    NULL::text AS customer_email,
    NULL::text AS service_id,
    h.reference_code,
    h.order_item,
    h.quantity,
    h.total_amount,
    h.payment_status,
    h.paid_amount,
    h.order_status,
    h.order_date::timestamp AT TIME ZONE 'Asia/Manila' AS order_date,
    h.order_date::timestamp AT TIME ZONE 'Asia/Manila' AS status_updated_at,
    CASE WHEN h.order_status = 'Completed' THEN h.order_date::timestamp AT TIME ZONE 'Asia/Manila' ELSE NULL END AS completed_at,
    h.order_date::timestamp AT TIME ZONE 'Asia/Manila' AS created_at
  FROM public.historical_order_records h
)
SELECT * FROM inquiry_rows
UNION ALL SELECT * FROM legacy_customer_rows
UNION ALL SELECT * FROM walk_in_rows
UNION ALL SELECT * FROM historical_rows;

REVOKE ALL ON public.admin_order_transactions_pre_revenue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_order_transactions_pre_revenue TO service_role;
REVOKE ALL ON public.admin_order_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_order_transactions TO service_role;
