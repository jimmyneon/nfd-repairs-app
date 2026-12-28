-- A category stocktake is complete when that category (not the entire shop)
-- has been counted. Keep the original three-argument RPC for older clients.
ALTER TABLE public.stock_scans ADD COLUMN IF NOT EXISTS check_category text;
CREATE INDEX IF NOT EXISTS stock_scans_category_check_idx ON public.stock_scans(check_category, created_at DESC)
  WHERE action='check_category';

CREATE OR REPLACE FUNCTION public.reconcile_stock_category(p_check_id uuid, p_counts jsonb, p_full boolean, p_category text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  marker public.stock_scans%ROWTYPE;
  conflicts uuid[];
  corrections integer;
  result jsonb;
  op text := 'check:' || p_check_id::text;
BEGIN
  IF p_category IS NULL OR p_category NOT IN ('screen','battery','other') OR p_check_id IS NULL OR p_full IS NULL
      OR p_counts IS NULL OR jsonb_typeof(p_counts)<>'array' THEN RAISE EXCEPTION 'Invalid stock category check'; END IF;
  IF jsonb_array_length(p_counts) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Invalid count length'; END IF;
  BEGIN
    LOCK TABLE public.stock_items IN EXCLUSIVE MODE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN RETURN jsonb_build_object('busy',true);
  END;
  SELECT * INTO marker FROM public.stock_scans WHERE operation_id=op;
  IF FOUND THEN
    IF marker.check_category IS DISTINCT FROM p_category THEN RAISE EXCEPTION 'Check ID belongs to another scope'; END IF;
    SELECT count(*)::int INTO corrections FROM public.stock_scans WHERE stock_check_id=p_check_id AND action='adjust';
    RETURN jsonb_build_object('check_id',p_check_id,'checked_at',marker.created_at,'corrected',corrections,
      'full',marker.action='check_category','category',p_category);
  END IF;
  SELECT array_agg(c.item_id) INTO conflicts
  FROM jsonb_to_recordset(p_counts) AS c(item_id uuid)
  LEFT JOIN public.stock_items i ON i.id=c.item_id
  WHERE i.id IS NULL OR i.category IS DISTINCT FROM p_category;
  IF p_full THEN
    SELECT coalesce(conflicts, ARRAY[]::uuid[]) || coalesce(array_agg(i.id), ARRAY[]::uuid[]) INTO conflicts
    FROM public.stock_items i WHERE i.category=p_category
    AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_counts) AS c(item_id uuid) WHERE c.item_id=i.id);
  END IF;
  IF coalesce(cardinality(conflicts),0)>0 THEN RETURN jsonb_build_object('conflict',true,'conflicts',to_jsonb(conflicts)); END IF;
  -- Reuse the tested atomic stock reconciliation, under the same table lock.
  -- 'false' means it must not mark the entire shop checked.
  result := public.reconcile_stock_check(p_check_id,p_counts,false);
  IF result ? 'checked_at' THEN
    UPDATE public.stock_scans SET check_category=p_category, action=CASE WHEN p_full THEN 'check_category' ELSE 'check_partial' END WHERE operation_id=op;
    result := result || jsonb_build_object('full',p_full,'category',p_category);
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_stock_category(uuid,jsonb,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_stock_category(uuid,jsonb,boolean,text) TO service_role;
