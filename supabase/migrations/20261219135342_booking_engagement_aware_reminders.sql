-- Shared booking engagement clock for the gentle reminder and final expiry safeguards.
-- Do not count auto notifications echoed back by the SMS relay as staff conversations.
CREATE OR REPLACE FUNCTION public.booking_last_engagement(j public.jobs)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT greatest(
    CASE WHEN j.onboarding_completed_at >= j.created_at THEN j.onboarding_completed_at END,
    (SELECT max(e.created_at) FROM public.job_events e
      WHERE e.job_id=j.id AND e.created_at >= j.created_at AND e.type IN ('CUSTOMER_SMS','NOTE','PRICE_UPDATE')),
    (SELECT max(c.created_at) FROM public.conversation_messages c
      WHERE (c.job_id=j.id OR c.enquiry_id IN (SELECT e.id FROM public.enquiries e WHERE e.converted_job_id=j.id))
        AND c.created_at >= j.created_at
        AND (c.direction='inbound' OR (
          c.direction='outbound' AND c.template_key='STAFF_MANUAL'
          AND NOT EXISTS (
            SELECT 1 FROM public.conversation_messages a
              WHERE (a.job_id=j.id OR a.enquiry_id IN (SELECT e.id FROM public.enquiries e WHERE e.converted_job_id=j.id))
                AND a.direction='outbound'
                AND a.template_key NOT IN ('STAFF_MANUAL','SMS_SENT')
                AND a.message=c.message
                AND a.created_at BETWEEN c.created_at-interval '5 minutes' AND c.created_at+interval '5 minutes'
          )
        )))
  );
$$;

CREATE OR REPLACE FUNCTION public.booking_followup_context(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'last_engagement_at', public.booking_last_engagement(j),
    'planned_dropoff_date', (SELECT max(greatest(e.dropoff_date,e.preferred_date)) FROM public.enquiries e WHERE e.converted_job_id=j.id),
    'has_dropoff_note', EXISTS (SELECT 1 FROM public.enquiries e WHERE e.converted_job_id=j.id AND nullif(btrim(e.dropoff_note),'') IS NOT NULL),
    'booking_keep_open_at', j.booking_keep_open_at,
    'awaiting_device_followup_at', j.awaiting_device_followup_at,
    'status',j.status,
    'device_in_shop',j.device_in_shop
  ) FROM public.jobs j WHERE j.id=p_job_id;
$$;

REVOKE ALL ON FUNCTION public.booking_last_engagement(public.jobs) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.booking_followup_context(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_last_engagement(public.jobs) TO service_role;
GRANT EXECUTE ON FUNCTION public.booking_followup_context(uuid) TO service_role;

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
    AND greatest(coalesce(j.status_changed_at,j.created_at), j.deposit_requested_at, public.booking_last_engagement(j),
      (SELECT max(e.created_at) FROM public.job_events e
       WHERE e.job_id=j.id AND e.type IN ('CUSTOMER_SMS','NOTE','PRICE_UPDATE'))
    ) <= at_time - interval '14 days';
$$;
