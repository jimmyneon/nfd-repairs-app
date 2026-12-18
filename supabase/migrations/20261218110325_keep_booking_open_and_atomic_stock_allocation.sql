-- Pausing contacts is independent of repair status and never alters the customer-facing workflow.
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS booking_keep_open_at timestamptz;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS booking_keep_open_reason text;

CREATE OR REPLACE FUNCTION public.booking_expiry_eligible(j public.jobs, at_time timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT j.status IN ('AWAITING_DEVICE','QUOTE_APPROVED','AWAITING_DEPOSIT')
    AND (j.status = 'AWAITING_DEPOSIT' OR j.source IN ('enquiry_conversion','sms_acceptance'))
    AND j.booking_keep_open_at IS NULL
    AND j.device_in_shop IS FALSE AND j.customer_arrived_at IS NULL
    AND j.deposit_received IS NOT TRUE AND j.payment_received IS NOT TRUE
    AND j.deposit_received_at IS NULL
    AND j.parts_ordered_at IS NULL AND j.parts_expected_at IS NULL AND j.held_screen_id IS NULL
    AND j.is_warranty IS NOT TRUE AND j.linked_warranty_ticket_id IS NULL
    AND coalesce(j.source,'') NOT IN ('hdmi_repair_uk','staff_quick_log')
    AND nullif(btrim(j.delay_notes),'') IS NULL AND j.delay_reason IS NULL
    AND nullif(btrim(j.customer_notes),'') IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.hdmi_bookings b WHERE b.job_id=j.id)
    AND NOT EXISTS (SELECT 1 FROM public.payments p
      WHERE p.job_id=j.id AND (p.paid_at IS NOT NULL OR p.status NOT IN ('expired','failed','cancelled','refunded')))
    AND NOT EXISTS (SELECT 1 FROM public.enquiries e
      WHERE e.converted_job_id=j.id AND (
        e.deposit_received IS TRUE OR e.deposit_received_at IS NOT NULL
        OR e.dropoff_date >= (at_time AT TIME ZONE 'Europe/London')::date - 13
        OR e.preferred_date >= (at_time AT TIME ZONE 'Europe/London')::date - 13
        OR nullif(btrim(e.dropoff_note),'') IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.payments p WHERE p.enquiry_ref=e.enquiry_ref
          AND (p.paid_at IS NOT NULL OR p.status NOT IN ('expired','failed','cancelled','refunded')))
      ))
    AND greatest(coalesce(j.status_changed_at,j.created_at), j.deposit_requested_at,
      (SELECT max(e.created_at) FROM public.job_events e
       WHERE e.job_id=j.id AND e.type IN ('CUSTOMER_SMS','NOTE','PRICE_UPDATE'))
    ) <= at_time - interval '14 days';
$$;


-- A response after a drop-off reminder is a request for staff review, not permission
-- to cancel. Don't attempt to infer an appointment date from free-text SMS.
CREATE OR REPLACE FUNCTION nfdr_private.pause_booking_on_reply()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.type = 'CUSTOMER_SMS' THEN
    UPDATE public.jobs SET booking_keep_open_at=now(),
      booking_keep_open_reason='Customer replied to booking reminder — review message'
    WHERE id=NEW.job_id AND booking_keep_open_at IS NULL
      AND status IN ('AWAITING_DEVICE','QUOTE_APPROVED','AWAITING_DEPOSIT','PARTS_ARRIVED')
      AND device_in_shop IS FALSE
      AND (awaiting_device_followup_at IS NOT NULL OR booking_expiry_notice_attempted_at IS NOT NULL);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION nfdr_private.pause_booking_on_reply() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER pause_booking_on_reply AFTER INSERT ON public.job_events
FOR EACH ROW WHEN (NEW.type='CUSTOMER_SMS') EXECUTE FUNCTION nfdr_private.pause_booking_on_reply();

UPDATE public.jobs j SET booking_keep_open_at=now(),
  booking_keep_open_reason='Customer previously replied to booking reminder — review message'
WHERE j.booking_keep_open_at IS NULL AND j.device_in_shop IS FALSE
  AND j.status IN ('AWAITING_DEVICE','QUOTE_APPROVED','AWAITING_DEPOSIT','PARTS_ARRIVED')
  AND EXISTS (SELECT 1 FROM public.job_events e WHERE e.job_id=j.id AND e.type='CUSTOMER_SMS'
    AND e.created_at>=least(j.awaiting_device_followup_at,j.booking_expiry_notice_attempted_at));

-- Shared atomic job stock movement. The job row serialises allocation and completion,
-- the item row serialises deductions, and the existing event ledger provides deduplication.
CREATE OR REPLACE FUNCTION public.move_job_stock(p_job_id uuid, p_item_id uuid, p_action text, p_manual boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE j public.jobs%ROWTYPE; item public.stock_items%ROWTYPE; net integer; new_quantity integer;
BEGIN
  IF p_action NOT IN ('allocate','use','return') THEN RAISE EXCEPTION 'Invalid stock action'; END IF;
  SELECT * INTO j FROM public.jobs WHERE id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','Job not found'); END IF;
  IF p_action='allocate' AND NOT (
    j.type='repair' AND j.device_in_shop IS TRUE AND j.status IN ('RECEIVED','IN_REPAIR')
    AND j.requires_parts_order IS NOT TRUE AND j.is_warranty IS NOT TRUE
  ) THEN RETURN jsonb_build_object('skipped',true); END IF;
  IF p_action IN ('allocate','use') AND (j.status='CANCELLED' OR j.repair_outcome='unrepaired')
    THEN RETURN jsonb_build_object('skipped',true); END IF;
  SELECT * INTO item FROM public.stock_items WHERE id=p_item_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','Item not found'); END IF;
  SELECT coalesce(sum(CASE metadata->>'stock_action' WHEN 'use' THEN 1 WHEN 'return' THEN -1 ELSE 0 END),0)::integer
    INTO net FROM public.job_events WHERE job_id=p_job_id AND type='SYSTEM' AND metadata->>'item_id'=p_item_id::text;
  IF (p_action='return' AND net<=0) OR (p_action<>'return' AND net>0) THEN
    RETURN jsonb_build_object('already',true,'quantity',item.quantity);
  END IF;
  IF p_action<>'return' AND item.quantity<=0 THEN
    IF NOT EXISTS (SELECT 1 FROM public.job_events WHERE job_id=p_job_id AND metadata->>'stock_action'='use_at_zero' AND metadata->>'item_id'=p_item_id::text) THEN
      INSERT INTO public.job_events(job_id,type,message,metadata) VALUES(p_job_id,'SYSTEM',
        'Stock: '||item.name||' is at 0 — check stock count',
        jsonb_build_object('stock_action','use_at_zero','item_id',p_item_id));
    END IF;
    RETURN jsonb_build_object('error',item.name||' is already at 0 — check stock count');
  END IF;
  -- Do not allocate somebody else's held screen.
  IF p_action='allocate' AND item.category='screen' AND item.quantity<=(
    SELECT count(*) FROM public.jobs h WHERE h.id<>p_job_id AND h.held_screen_id=p_item_id
      AND ((h.status='AWAITING_DEVICE' AND h.created_at>now()-interval '72 hours')
           OR h.status IN ('RECEIVED','IN_REPAIR','DIAGNOSTIC','PARTS_ARRIVED','PARTS_ORDERED'))
      AND NOT EXISTS (SELECT 1 FROM public.job_events e WHERE e.job_id=h.id AND e.metadata->>'stock_action'='use' AND e.metadata->>'item_id'=p_item_id::text)
  ) THEN RETURN jsonb_build_object('error','Screen reserved for another booking'); END IF;
  new_quantity := item.quantity + CASE WHEN p_action='return' THEN 1 ELSE -1 END;
  UPDATE public.stock_items SET quantity=new_quantity, updated_at=now(),
    order_needed=CASE WHEN p_action<>'return' AND order_on_demand IS TRUE AND new_quantity<=coalesce(reorder_level,0) THEN true ELSE order_needed END
    WHERE id=p_item_id;
  INSERT INTO public.stock_scans(item_id,delta,action) VALUES(p_item_id,
    CASE WHEN p_action='return' THEN 1 ELSE -1 END, CASE WHEN p_action='return' THEN 'adjust' ELSE 'out' END);
  INSERT INTO public.job_events(job_id,type,message,metadata) VALUES(p_job_id,'SYSTEM',
    CASE p_action WHEN 'allocate' THEN 'Stock allocated at booking: ' WHEN 'return' THEN 'Stock returned: ' ELSE 'Stock used: ' END
      ||item.name||' ('||item.quantity||' → '||new_quantity||')',
    jsonb_build_object('stock_action',CASE WHEN p_action='return' THEN 'return' ELSE 'use' END,
      'item_id',p_item_id,'phase',p_action,'manual',p_manual));
  RETURN jsonb_build_object('applied',true,'quantity',new_quantity);
END;
$$;
REVOKE ALL ON FUNCTION public.move_job_stock(uuid,uuid,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_job_stock(uuid,uuid,text,boolean) TO service_role;

-- Early allocations are counted in quantity, so don't subtract the same screen again.
CREATE OR REPLACE FUNCTION public.screen_holds() RETURNS TABLE(item_id uuid, held integer)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT j.held_screen_id,count(*)::int FROM public.jobs j
  WHERE j.held_screen_id IS NOT NULL AND (
    (j.status='AWAITING_DEVICE' AND j.created_at>now()-interval '72 hours')
    OR j.status IN ('RECEIVED','IN_REPAIR','DIAGNOSTIC','PARTS_ARRIVED','PARTS_ORDERED')
  ) AND (SELECT coalesce(sum(CASE e.metadata->>'stock_action' WHEN 'use' THEN 1 WHEN 'return' THEN -1 ELSE 0 END),0)
    FROM public.job_events e WHERE e.job_id=j.id AND e.metadata->>'item_id'=j.held_screen_id::text)=0
  GROUP BY j.held_screen_id;
$$;

-- If a job is cancelled before work begins, release its unused intake allocation.
-- Once work has started, return only when staff explicitly mark it unrepaired.
CREATE OR REPLACE FUNCTION nfdr_private.release_cancelled_stock_allocation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE movement record; n integer; part_name text;
BEGIN
  IF NEW.status<>'CANCELLED' OR OLD.status=NEW.status THEN RETURN NEW; END IF;
  IF OLD.status NOT IN ('RECEIVED','AWAITING_DEVICE','QUOTE_APPROVED') AND NEW.repair_outcome IS DISTINCT FROM 'unrepaired' THEN
    RETURN NEW;
  END IF;
  FOR movement IN
    SELECT (e.metadata->>'item_id')::uuid AS item_id
    FROM public.job_events e WHERE e.job_id=NEW.id AND e.type='SYSTEM'
      AND e.metadata->>'item_id' IS NOT NULL
      AND e.metadata->>'item_id' ~ '^[0-9a-fA-F-]{36}$'
    GROUP BY e.metadata->>'item_id'
    HAVING sum(CASE e.metadata->>'stock_action' WHEN 'use' THEN 1 WHEN 'return' THEN -1 ELSE 0 END)>0
      AND bool_or(e.metadata->>'phase'='allocate') AND NOT bool_or(coalesce(e.metadata->>'manual','false')='true')
  LOOP
    UPDATE public.stock_items SET quantity=quantity+1,updated_at=now()
      WHERE id=movement.item_id RETURNING quantity,name INTO n,part_name;
    IF FOUND THEN
      INSERT INTO public.stock_scans(item_id,delta,action) VALUES(movement.item_id,1,'adjust');
      INSERT INTO public.job_events(job_id,type,message,metadata) VALUES(NEW.id,'SYSTEM',
        'Stock allocation released on cancellation: '||part_name||' (now '||n||')',
        jsonb_build_object('stock_action','return','item_id',movement.item_id,'phase','cancelled'));
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION nfdr_private.release_cancelled_stock_allocation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER release_cancelled_stock_allocation AFTER UPDATE OF status ON public.jobs
FOR EACH ROW WHEN (NEW.status='CANCELLED' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION nfdr_private.release_cancelled_stock_allocation();
