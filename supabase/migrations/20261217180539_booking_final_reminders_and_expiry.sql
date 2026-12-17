-- One final notice, followed by a full seven-day grace period.
-- Store the claim before sending so concurrent cron invocations cannot send
-- the same notice twice. Failed/unconfirmed attempts require staff review.
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS booking_expiry_notice_attempted_at timestamptz;

CREATE OR REPLACE FUNCTION public.booking_expiry_eligible(j public.jobs, at_time timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT j.status IN ('AWAITING_DEVICE','QUOTE_APPROVED','AWAITING_DEPOSIT')
    AND (j.status = 'AWAITING_DEPOSIT' OR j.source IN ('enquiry_conversion','sms_acceptance'))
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

CREATE OR REPLACE FUNCTION public.claim_booking_expiry_notices(p_limit integer DEFAULT 20)
RETURNS TABLE(id uuid, job_ref text, customer_name text, customer_phone text, customer_email text,
              device_make text, device_model text, status text, tracking_token text, short_token text,
              message_preference text, attempted_at timestamptz)
LANGUAGE sql SET search_path = ''
AS $$
  WITH candidates AS (
    SELECT j.id FROM public.jobs j
    WHERE public.booking_expiry_eligible(j, now())
      AND j.booking_expiry_notice_attempted_at IS NULL
      AND (j.status='AWAITING_DEPOSIT'
        OR j.awaiting_device_followup_at <= now()-interval '7 days'
        OR (j.awaiting_device_followup_at IS NULL AND j.created_at <= now()-interval '21 days'))
      AND (nullif(btrim(j.customer_phone),'') IS NOT NULL OR nullif(btrim(j.customer_email),'') IS NOT NULL)
    ORDER BY j.created_at
    LIMIT greatest(0,least(coalesce(p_limit,20),20))
    FOR UPDATE OF j SKIP LOCKED
  ), claimed AS (
    UPDATE public.jobs j SET booking_expiry_notice_attempted_at=now()
    FROM candidates c WHERE j.id=c.id
    RETURNING j.*
  )
  SELECT c.id,c.job_ref::text,c.customer_name,c.customer_phone,c.customer_email,c.device_make,c.device_model,
    c.status,c.tracking_token::text,c.short_token::text,c.message_preference,c.booking_expiry_notice_attempted_at
  FROM claimed c;
$$;

-- Only close when a final notification was actually logged as sent and seven full days
-- have elapsed. Recheck all guards in the same transaction and do not send a further SMS.
CREATE OR REPLACE FUNCTION public.expire_abandoned_bookings()
RETURNS integer LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE count_closed integer;
BEGIN
  -- Avoid closing on regular non-trading days or the Christmas/New Year holidays.
  IF extract(isodow FROM now() AT TIME ZONE 'Europe/London') IN (2,7)
    OR to_char(now() AT TIME ZONE 'Europe/London','MM-DD') IN ('12-25','12-26','01-01')
  THEN RETURN 0; END IF;
  WITH candidates AS (
    SELECT j.id,j.status AS previous_status,j.booking_expiry_notice_attempted_at
    FROM public.jobs j
    CROSS JOIN LATERAL (
      SELECT max(s.sent_at) AS sent_at FROM (
        SELECT coalesce(sl.sent_at,sl.created_at) AS sent_at FROM public.sms_logs sl
        WHERE sl.job_id=j.id AND sl.template_key='BOOKING_EXPIRY_NOTICE' AND sl.status='SENT'
          AND sl.created_at>=j.booking_expiry_notice_attempted_at
        UNION ALL
        SELECT coalesce(el.sent_at,el.created_at) FROM public.email_logs el
        WHERE el.job_id=j.id AND el.template_key='BOOKING_EXPIRY_NOTICE' AND el.status='SENT'
          AND el.created_at>=j.booking_expiry_notice_attempted_at
      ) s
    ) notice
    WHERE j.booking_expiry_notice_attempted_at IS NOT NULL
      AND notice.sent_at <= now()-interval '7 days'
      AND public.booking_expiry_eligible(j,now())
      AND coalesce(j.status_changed_at,j.created_at) <= j.booking_expiry_notice_attempted_at
      AND (j.deposit_requested_at IS NULL OR j.deposit_requested_at<=j.booking_expiry_notice_attempted_at)
      AND NOT EXISTS (SELECT 1 FROM public.job_events e WHERE e.job_id=j.id
        AND e.created_at > j.booking_expiry_notice_attempted_at
        AND e.type IN ('CUSTOMER_SMS','NOTE','PRICE_UPDATE','STATUS_CHANGE'))
      AND NOT EXISTS (SELECT 1 FROM public.enquiries e WHERE e.converted_job_id=j.id
        AND e.updated_at > j.booking_expiry_notice_attempted_at)
    FOR UPDATE OF j SKIP LOCKED
  ), cancelled AS (
    UPDATE public.jobs j
      SET status='CANCELLED',cancellation_reason='NO_RESPONSE',
        cancellation_notes='Booking expired: no device received or deposit paid after final reminder and seven-day grace period.',
        closed_at=now()
    FROM candidates c WHERE j.id=c.id AND public.booking_expiry_eligible(j,now())
    RETURNING j.id,c.previous_status,c.booking_expiry_notice_attempted_at
  ), logged AS (
    INSERT INTO public.job_events(job_id,type,message,metadata)
    SELECT id,'SYSTEM','Booking automatically cancelled after final reminder and seven-day grace period',
      jsonb_build_object('previous_status',previous_status,'cancellation_reason','NO_RESPONSE',
        'notice_attempted_at',booking_expiry_notice_attempted_at)
    FROM cancelled RETURNING 1
  )
  SELECT count(*)::integer INTO count_closed FROM logged;
  RETURN count_closed;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.booking_expiry_eligible(public.jobs,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_booking_expiry_notices(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.expire_abandoned_bookings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_expiry_eligible(public.jobs,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_booking_expiry_notices(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_abandoned_bookings() TO service_role;
SELECT cron.schedule('expire-abandoned-bookings-daily','0 11 * * *','SELECT public.expire_abandoned_bookings();');
