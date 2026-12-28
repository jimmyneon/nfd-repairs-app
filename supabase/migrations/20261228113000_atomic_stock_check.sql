-- A stocktake is not a delivery or repair use. Reconcile explicitly observed
-- quantities, avoid clobbering intervening job allocations, and make retries safe.
ALTER TABLE public.stock_scans ADD COLUMN IF NOT EXISTS stock_check_id uuid;
ALTER TABLE public.stock_scans ADD COLUMN IF NOT EXISTS operation_id text;
CREATE UNIQUE INDEX IF NOT EXISTS stock_scans_operation_id_uidx
  ON public.stock_scans(operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS stock_scans_stock_check_idx
  ON public.stock_scans(stock_check_id) WHERE stock_check_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.reconcile_stock_check(p_check_id uuid, p_counts jsonb, p_full boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  marker public.stock_scans%ROWTYPE;
  conflicts uuid[];
  corrections integer := 0;
  receipt timestamptz;
  line record;
  op text := 'check:' || p_check_id::text;
BEGIN
  IF p_check_id IS NULL OR p_full IS NULL OR p_counts IS NULL OR jsonb_typeof(p_counts) <> 'array' THEN
    RAISE EXCEPTION 'Invalid stock check';
  END IF;
  IF jsonb_array_length(p_counts) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Invalid count length'; END IF;
  -- Serialise stock writers for the short reconciliation transaction, including
  -- job allocations and item creation/deletion. Reads remain available.
  BEGIN
    LOCK TABLE public.stock_items IN EXCLUSIVE MODE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RETURN jsonb_build_object('busy',true);
  END;
  SELECT * INTO marker FROM public.stock_scans WHERE operation_id = op;
  IF FOUND THEN
    SELECT count(*)::int INTO corrections FROM public.stock_scans WHERE stock_check_id=p_check_id AND action='adjust';
    RETURN jsonb_build_object('check_id',p_check_id,'checked_at',marker.created_at,'corrected',corrections,'full',marker.action='check');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_counts) AS c(item_id uuid, counted integer, expected integer, version timestamptz)
    WHERE c.item_id IS NULL OR c.counted IS NULL OR c.counted<0 OR c.expected IS NULL OR c.expected<0 OR c.version IS NULL
  ) OR (SELECT count(DISTINCT item_id) FROM jsonb_to_recordset(p_counts) AS c(item_id uuid)) <> jsonb_array_length(p_counts) THEN
    RAISE EXCEPTION 'Invalid or duplicate stock count';
  END IF;
  SELECT array_agg(c.item_id) INTO conflicts
  FROM jsonb_to_recordset(p_counts) AS c(item_id uuid, counted integer, expected integer, version timestamptz)
  LEFT JOIN public.stock_items i ON i.id=c.item_id
  WHERE i.id IS NULL OR i.quantity IS DISTINCT FROM c.expected OR i.updated_at IS DISTINCT FROM c.version;
  IF p_full THEN
    SELECT coalesce(conflicts, ARRAY[]::uuid[]) || coalesce(array_agg(i.id), ARRAY[]::uuid[])
    INTO conflicts FROM public.stock_items i
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_counts) AS c(item_id uuid) WHERE c.item_id=i.id);
  END IF;
  IF coalesce(cardinality(conflicts),0)>0 THEN
    RETURN jsonb_build_object('conflict',true,'conflicts',to_jsonb(conflicts));
  END IF;

  FOR line IN SELECT * FROM jsonb_to_recordset(p_counts) AS c(item_id uuid, counted integer, expected integer)
    WHERE counted<>expected ORDER BY item_id
  LOOP
    -- Preserve reorder and outstanding-order flags: a count correction is not
    -- an incoming parcel, and should not appear in repair-use statistics.
    UPDATE public.stock_items SET quantity=line.counted, updated_at=clock_timestamp() WHERE id=line.item_id;
    INSERT INTO public.stock_scans(item_id,delta,action,stock_check_id)
      VALUES(line.item_id,line.counted-line.expected,'adjust',p_check_id);
    corrections := corrections+1;
  END LOOP;
  INSERT INTO public.stock_scans(delta,action,stock_check_id,operation_id)
    VALUES(0,CASE WHEN p_full THEN 'check' ELSE 'check_partial' END,p_check_id,op)
    RETURNING created_at INTO receipt;
  RETURN jsonb_build_object('check_id',p_check_id,'checked_at',receipt,'corrected',corrections,'full',p_full);
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_stock_check(uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_stock_check(uuid,jsonb,boolean) TO service_role;

-- A normal offline scan also needs an atomic quantity change and a stable
-- operation ID, otherwise a dropped response can apply the same scan twice.
CREATE OR REPLACE FUNCTION public.apply_stock_scan(p_operation_id text, p_item_id uuid, p_delta integer, p_barcode text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  item public.stock_items%ROWTYPE;
  existing public.stock_scans%ROWTYPE;
  new_quantity integer;
  op text := 'scan:' || p_operation_id;
BEGIN
  IF p_operation_id IS NULL OR length(p_operation_id)>100 OR p_item_id IS NULL OR
    p_delta IS NULL OR p_delta=0 OR p_delta NOT BETWEEN -50 AND 50 THEN
    RAISE EXCEPTION 'Invalid stock scan';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(op,0));
  -- Take a writer lock before selecting a row, so a concurrent full check
  -- never deadlocks with a scan upgrading its lock from read to write.
  LOCK TABLE public.stock_items IN ROW EXCLUSIVE MODE;
  SELECT * INTO existing FROM public.stock_scans WHERE operation_id=op;
  IF FOUND THEN
    IF existing.item_id IS DISTINCT FROM p_item_id THEN RETURN jsonb_build_object('error','Scan ID already belongs to another item'); END IF;
    SELECT quantity INTO new_quantity FROM public.stock_items WHERE id=p_item_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Item not found'); END IF;
    RETURN jsonb_build_object('quantity',new_quantity,'duplicate',true);
  END IF;
  SELECT * INTO item FROM public.stock_items WHERE id=p_item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','Item not found'); END IF;
  IF p_barcode IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.stock_barcodes WHERE barcode=p_barcode AND item_id=p_item_id) THEN
    RETURN jsonb_build_object('error','Barcode no longer belongs to this item');
  END IF;
  new_quantity := greatest(0,item.quantity+p_delta);
  UPDATE public.stock_items SET quantity=new_quantity,updated_at=clock_timestamp(),
    on_order=CASE WHEN p_delta>0 THEN false ELSE on_order END,
    order_needed=CASE WHEN p_delta>0 THEN false ELSE order_needed END
    WHERE id=p_item_id;
  INSERT INTO public.stock_scans(item_id,barcode,delta,action,operation_id)
    VALUES(p_item_id,p_barcode,new_quantity-item.quantity,CASE WHEN p_delta<0 THEN 'out' ELSE 'in' END,op);
  RETURN jsonb_build_object('quantity',new_quantity);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_stock_scan(text,uuid,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_stock_scan(text,uuid,integer,text) TO service_role;
