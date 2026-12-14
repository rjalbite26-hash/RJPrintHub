CREATE TABLE IF NOT EXISTS public.service_review_likes (
  review_id UUID NOT NULL REFERENCES public.service_reviews(id) ON DELETE CASCADE,
  voter_hash TEXT NOT NULL CHECK (voter_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (review_id, voter_hash)
);

CREATE INDEX IF NOT EXISTS service_review_likes_review_idx
  ON public.service_review_likes (review_id);

CREATE INDEX IF NOT EXISTS service_review_likes_voter_idx
  ON public.service_review_likes (voter_hash);

ALTER TABLE public.service_review_likes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.service_review_likes FROM anon, authenticated;
GRANT ALL ON TABLE public.service_review_likes TO service_role;

CREATE OR REPLACE FUNCTION public.get_service_review_like_summaries(p_voter_hash TEXT DEFAULT NULL)
RETURNS TABLE (review_id UUID, like_count BIGINT, liked_by_viewer BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    review.id,
    COUNT(like_row.voter_hash)::BIGINT,
    COALESCE(BOOL_OR(like_row.voter_hash = p_voter_hash), FALSE)
  FROM public.service_reviews AS review
  LEFT JOIN public.service_review_likes AS like_row ON like_row.review_id = review.id
  GROUP BY review.id;
$$;

CREATE OR REPLACE FUNCTION public.set_service_review_like(
  p_review_id UUID,
  p_voter_hash TEXT,
  p_liked BOOLEAN
)
RETURNS TABLE (like_count BIGINT, liked_by_viewer BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_voter_hash IS NULL OR p_voter_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid voter identity';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.service_reviews WHERE id = p_review_id) THEN
    RETURN;
  END IF;

  IF p_liked THEN
    INSERT INTO public.service_review_likes (review_id, voter_hash)
    VALUES (p_review_id, p_voter_hash)
    ON CONFLICT (review_id, voter_hash) DO NOTHING;
  ELSE
    DELETE FROM public.service_review_likes
    WHERE review_id = p_review_id AND voter_hash = p_voter_hash;
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*)::BIGINT,
    EXISTS (
      SELECT 1 FROM public.service_review_likes
      WHERE review_id = p_review_id AND voter_hash = p_voter_hash
    )
  FROM public.service_review_likes
  WHERE review_id = p_review_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_service_review_like_summaries(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_service_review_like(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_service_review_like_summaries(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_service_review_like(UUID, TEXT, BOOLEAN) TO service_role;
