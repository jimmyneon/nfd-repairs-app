-- Main booking changes are separate from limited progress-contact permissions.
CREATE TABLE IF NOT EXISTS public.job_booking_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('update','transfer')),
  expected_token text NOT NULL,
  booking_phone text NOT NULL,
  booking_name text NOT NULL,
  booking_email text,
  new_name text NOT NULL CHECK(length(new_name) BETWEEN 1 AND 100),
  new_phone text NOT NULL CHECK(new_phone ~ '^\+447[0-9]{9}$'),
  needs_new_number boolean NOT NULL,
  code_hash text NOT NULL,
  salt text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  owner_verified_at timestamptz,
  recipient_code_hash text,
  recipient_salt text,
  recipient_attempts integer NOT NULL DEFAULT 0,
  recipient_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  used_at timestamptz
);
ALTER TABLE public.job_booking_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_booking_changes FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.job_booking_changes TO service_role;
CREATE INDEX IF NOT EXISTS job_booking_changes_job_time ON public.job_booking_changes(job_id,created_at DESC);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    PERFORM cron.schedule('cleanup-booking-change-codes','20 3 * * *',
      'DELETE FROM public.job_booking_changes WHERE created_at < now() - interval ''1 day''');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.verify_job_booking_change(
  p_job_id uuid,p_change_id uuid,p_code_hash text,
  p_recipient_hash text DEFAULT NULL,p_recipient_salt text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE c public.job_booking_changes; j public.jobs; v_token text; v_short text; v_rotate boolean;
BEGIN
  SELECT * INTO c FROM public.job_booking_changes WHERE id=p_change_id AND job_id=p_job_id FOR UPDATE;
  IF NOT FOUND OR c.used_at IS NOT NULL OR c.expires_at<=now() THEN
    RETURN jsonb_build_object('success',false,'error','This code has expired or has already been used. Start again for a new code.');
  END IF;
  SELECT * INTO j FROM public.jobs WHERE id=p_job_id FOR UPDATE;
  IF NOT FOUND OR j.tracking_token IS DISTINCT FROM c.expected_token OR j.customer_phone IS DISTINCT FROM c.booking_phone
    OR j.customer_name IS DISTINCT FROM c.booking_name OR j.customer_email IS DISTINCT FROM c.booking_email THEN
    RETURN jsonb_build_object('success',false,'error','The booking details have changed. Please start again.');
  END IF;
  IF c.owner_verified_at IS NULL THEN
    IF c.attempts>=5 THEN RETURN jsonb_build_object('success',false,'error','Too many attempts. Please request a new code.'); END IF;
    UPDATE public.job_booking_changes SET attempts=attempts+1 WHERE id=c.id;
    IF c.code_hash IS DISTINCT FROM p_code_hash THEN RETURN jsonb_build_object('success',false,'error','That code does not match. Please try again.'); END IF;
    UPDATE public.job_booking_changes SET owner_verified_at=now() WHERE id=c.id;
    IF c.needs_new_number THEN
      IF p_recipient_hash IS NULL OR p_recipient_salt IS NULL THEN RAISE EXCEPTION 'Recipient code was not prepared'; END IF;
      UPDATE public.job_booking_changes SET recipient_code_hash=p_recipient_hash,recipient_salt=p_recipient_salt,expires_at=now()+interval '10 minutes' WHERE id=c.id;
      RETURN jsonb_build_object('success',true,'complete',false,'nextStep','new_number','phone',c.new_phone);
    END IF;
  ELSE
    IF c.recipient_attempts>=5 THEN RETURN jsonb_build_object('success',false,'error','Too many attempts. Please start again.'); END IF;
    UPDATE public.job_booking_changes SET recipient_attempts=recipient_attempts+1 WHERE id=c.id;
    IF c.recipient_code_hash IS NULL OR c.recipient_code_hash IS DISTINCT FROM p_code_hash THEN
      RETURN jsonb_build_object('success',false,'error','That code does not match. Please try again.');
    END IF;
    UPDATE public.job_booking_changes SET recipient_verified_at=now() WHERE id=c.id;
  END IF;
  v_rotate:=c.needs_new_number OR c.kind='transfer';
  v_token:=j.tracking_token; v_short:=j.short_token;
  IF v_rotate THEN
    v_token:=gen_random_uuid()::text;
    LOOP
      v_short:=substring(replace(gen_random_uuid()::text,'-',''),1,8);
      EXIT WHEN NOT EXISTS(SELECT 1 FROM public.jobs WHERE short_token=v_short);
    END LOOP;
  END IF;
  -- Keep saved payment/invoice records intact. Transfer changes only this booking,
  -- unlinks the previous customer's profile and stops their email/marketing updates.
  UPDATE public.jobs SET customer_name=c.new_name,customer_phone=c.new_phone,
    customer_email=CASE WHEN c.kind='transfer' THEN NULL ELSE customer_email END,
    customer_id=CASE WHEN c.kind='transfer' THEN NULL ELSE customer_id END,
    customer_flag=CASE WHEN c.kind='transfer' THEN NULL ELSE customer_flag END,
    customer_flag_notes=CASE WHEN c.kind='transfer' THEN NULL ELSE customer_flag_notes END,
    marketing_opt_in=CASE WHEN c.kind='transfer' THEN false ELSE marketing_opt_in END,
    marketing_opt_in_at=CASE WHEN c.kind='transfer' THEN NULL ELSE marketing_opt_in_at END,
    tracking_token=v_token,short_token=v_short,
    quote_action_token=CASE WHEN v_rotate THEN NULL ELSE quote_action_token END,
    quote_action_token_revoked_at=CASE WHEN v_rotate THEN now() ELSE quote_action_token_revoked_at END
    WHERE id=j.id;
  IF v_rotate THEN
    UPDATE public.enquiries SET quote_action_token_revoked_at=now() WHERE converted_job_id=j.id OR id=j.quote_request_id;
    UPDATE public.sms_logs SET status='FAILED',retry_count=10,error_message='Superseded by verified booking contact change'
      WHERE job_id=j.id AND status IN ('PENDING','FAILED') AND coalesce(error_message,'') NOT LIKE 'relay_message_id:%';
    UPDATE public.job_contact_challenges SET used_at=now() WHERE job_id=j.id AND used_at IS NULL;
    UPDATE public.job_booking_changes SET used_at=now() WHERE job_id=j.id AND used_at IS NULL AND id<>c.id;
  END IF;
  IF c.kind='transfer' THEN
    UPDATE public.job_authorised_contacts SET revoked_at=now(),receive_updates=false WHERE job_id=j.id AND revoked_at IS NULL;
    UPDATE public.job_contact_updates SET state='skipped' WHERE job_id=j.id AND state='pending';
  END IF;
  UPDATE public.job_booking_changes SET used_at=now() WHERE id=c.id;
  INSERT INTO public.job_events(job_id,type,message,metadata) VALUES(j.id,'SYSTEM',
    CASE WHEN c.kind='transfer' THEN 'Customer verified a handover of this booking to ' ELSE 'Customer verified updated booking details for ' END||c.new_name||' ('||c.new_phone||').',
    jsonb_build_object('booking_change',c.kind,'previous_name',j.customer_name,'previous_phone',j.customer_phone,
      'previous_email',j.customer_email,'new_name',c.new_name,'new_phone',c.new_phone,'method','booking_sms_code','new_number_verified',c.needs_new_number,'tracking_link_rotated',v_rotate));
  INSERT INTO public.notifications(type,title,body,job_id,link) VALUES('CUSTOMER_REPLY',
    CASE WHEN c.kind='transfer' THEN 'Booking handed over: ' ELSE 'Booking details updated: ' END||j.job_ref,
    'Verified customer change to '||c.new_name||' ('||c.new_phone||').',j.id,'/app/jobs/'||j.id::text);
  RETURN jsonb_build_object('success',true,'complete',true,'kind',c.kind,'linkChanged',v_rotate,'phone',c.new_phone,'trackingToken',v_token);
END $$;
REVOKE ALL ON FUNCTION public.verify_job_booking_change(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.verify_job_booking_change(uuid,uuid,text,text,text) TO service_role;
