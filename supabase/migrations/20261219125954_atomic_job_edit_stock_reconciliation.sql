-- Staff edits and stock movements must commit together, or neither does.
CREATE OR REPLACE FUNCTION public.edit_job_with_stock(
  p_job_id uuid, p_expected_updated_at timestamptz, p_patch jsonb,
  p_ledger_ids text[], p_return uuid[], p_use uuid[], p_phase text,
  p_clear_hold boolean, p_warning text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; actual_ids text[]; item_id uuid; r jsonb;
BEGIN
  SELECT * INTO j FROM public.jobs WHERE id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
  IF j.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Job changed since it was opened. Refresh and try again.';
  END IF;
  SELECT coalesce(array_agg(e.id::text ORDER BY e.id::text),ARRAY[]::text[])
    INTO actual_ids FROM public.job_events e WHERE e.job_id=p_job_id AND e.type='SYSTEM'
    AND e.metadata->>'stock_action' IN ('use','return');
  IF actual_ids IS DISTINCT FROM p_ledger_ids THEN
    RAISE EXCEPTION 'Stock changed since it was checked. Refresh and try again.';
  END IF;
  IF p_phase NOT IN ('allocate','use') THEN RAISE EXCEPTION 'Invalid stock phase'; END IF;
  -- Lock all affected items in stable order before any movement.
  PERFORM 1 FROM public.stock_items s WHERE s.id=ANY(p_return||p_use) ORDER BY s.id FOR UPDATE;
  UPDATE public.jobs SET
    device_type=p_patch->>'device_type', device_make=p_patch->>'device_make',
    device_model=p_patch->>'device_model', issue=p_patch->>'issue',
    description=p_patch->>'description', price_total=(p_patch->>'price_total')::numeric,
    repair_type=CASE WHEN j.repair_type=j.issue THEN p_patch->>'issue' ELSE j.repair_type END,
    held_screen_id=CASE WHEN p_clear_hold THEN NULL ELSE j.held_screen_id END
    WHERE id=p_job_id;
  FOREACH item_id IN ARRAY p_return LOOP
    r:=public.move_job_stock(p_job_id,item_id,'return');
    IF NOT coalesce((r->>'applied')::boolean,false) THEN RAISE EXCEPTION 'Stock return failed: %',r; END IF;
  END LOOP;
  FOREACH item_id IN ARRAY p_use LOOP
    r:=public.move_job_stock(p_job_id,item_id,p_phase);
    IF NOT coalesce((r->>'applied')::boolean,false) THEN
      RAISE EXCEPTION '%',coalesce(r->>'error','Stock could not be deducted. Check the job and stock.');
    END IF;
  END LOOP;
  INSERT INTO public.job_events(job_id,type,message) VALUES(p_job_id,'SYSTEM','Job details updated by staff');
  IF nullif(p_warning,'') IS NOT NULL THEN
    INSERT INTO public.job_events(job_id,type,message) VALUES(p_job_id,'SYSTEM',p_warning);
  END IF;
  RETURN jsonb_build_object('success',true,'warning',p_warning);
END;
$$;
REVOKE ALL ON FUNCTION public.edit_job_with_stock(uuid,timestamptz,jsonb,text[],uuid[],uuid[],text,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.edit_job_with_stock(uuid,timestamptz,jsonb,text[],uuid[],uuid[],text,boolean,text) TO service_role;
