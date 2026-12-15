-- Persist customer account restrictions and the admin's unread-user cursor.
ALTER TABLE public.customer_accounts
  ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS status_reason TEXT,
  ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'customer_accounts_account_status_check'
      AND conrelid = 'public.customer_accounts'::regclass
  ) THEN
    ALTER TABLE public.customer_accounts
      ADD CONSTRAINT customer_accounts_account_status_check
      CHECK (account_status IN ('active', 'banned'));
  END IF;
END $$;

ALTER TABLE public.admin_profiles
  ADD COLUMN IF NOT EXISTS user_management_seen_at TIMESTAMPTZ;

-- Keep public review history and attribution after a login account is removed.
ALTER TABLE public.service_reviews ALTER COLUMN customer_account_id DROP NOT NULL;
DO $$
DECLARE constraint_name TEXT;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.service_reviews'::regclass
    AND contype = 'f'
    AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.service_reviews'::regclass AND attname = 'customer_account_id')];
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.service_reviews DROP CONSTRAINT %I', constraint_name);
  END IF;
  ALTER TABLE public.service_reviews
    ADD CONSTRAINT service_reviews_customer_account_id_fkey
    FOREIGN KEY (customer_account_id) REFERENCES public.customer_accounts(id) ON DELETE SET NULL;
END $$;

-- Hashes only: no email, Google subject, or live session token is retained.
CREATE TABLE IF NOT EXISTS public.customer_account_restrictions (
  lookup_hash TEXT PRIMARY KEY CHECK (char_length(lookup_hash) BETWEEN 70 AND 75),
  reason TEXT NOT NULL DEFAULT 'removed' CHECK (reason = 'removed'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.customer_account_restrictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_account_restrictions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.customer_account_restrictions TO service_role;

CREATE OR REPLACE FUNCTION public.admin_remove_customer_account(
  p_account_id UUID,
  p_lookup_hashes TEXT[]
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  removed_id UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.customer_accounts WHERE id = p_account_id) THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public.customer_account_restrictions (lookup_hash, reason)
  SELECT DISTINCT lookup_hash, 'removed'
  FROM unnest(coalesce(p_lookup_hashes, ARRAY[]::TEXT[])) AS items(lookup_hash)
  WHERE lookup_hash ~ '^(email|google|session):[a-f0-9]{64}$'
  ON CONFLICT (lookup_hash) DO NOTHING;

  DELETE FROM public.customer_sessions WHERE customer_account_id = p_account_id;
  DELETE FROM public.customer_addresses WHERE customer_account_id = p_account_id;
  DELETE FROM public.customer_email_otps
  WHERE email = (SELECT email FROM public.customer_accounts WHERE id = p_account_id);

  DELETE FROM public.customer_accounts WHERE id = p_account_id RETURNING id INTO removed_id;
  RETURN removed_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_remove_customer_account(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_remove_customer_account(UUID, TEXT[]) TO service_role;
