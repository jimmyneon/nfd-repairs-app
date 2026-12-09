-- Contact changes require a code sent to the ORIGINAL booking number.
CREATE TABLE IF NOT EXISTS public.job_authorised_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  phone text NOT NULL CHECK (phone ~ '^\+44[1-9][0-9]{9}$'),
  consent_at timestamptz NOT NULL DEFAULT now(),
  consent_version text NOT NULL,
  consent_method text NOT NULL CHECK (consent_method = 'booking_sms_code'),
  receive_updates boolean NOT NULL DEFAULT false,
  unsubscribe_token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  revoked_at timestamptz,
  UNIQUE(job_id, phone)
);
ALTER TABLE public.job_authorised_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_authorised_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_authorised_contacts TO service_role;
CREATE INDEX IF NOT EXISTS job_authorised_contacts_active_phone ON public.job_authorised_contacts(phone) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS public.job_contact_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN ('add','remove')),
  booking_phone text NOT NULL,
  name text NOT NULL,
  phone text NOT NULL,
  receive_updates boolean NOT NULL DEFAULT false,
  code_hash text NOT NULL,
  salt text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS job_contact_challenges_job_time ON public.job_contact_challenges(job_id, created_at DESC);
ALTER TABLE public.job_contact_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_contact_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_contact_challenges TO service_role;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    PERFORM cron.schedule('cleanup-repair-contact-codes','15 3 * * *',
      'DELETE FROM public.job_contact_challenges WHERE created_at < now() - interval ''1 day''');
  END IF;
END $$;
-- Row lock enforces the attempt limit and one-use codes under concurrency.
CREATE OR REPLACE FUNCTION public.verify_job_contact_permission(p_job_id uuid, p_challenge_id uuid, p_code_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE c public.job_contact_challenges; j public.jobs;
BEGIN
  SELECT * INTO c FROM public.job_contact_challenges WHERE id=p_challenge_id AND job_id=p_job_id FOR UPDATE;
  IF NOT FOUND OR c.used_at IS NOT NULL OR c.expires_at <= now() OR c.attempts >= 5 THEN
    RETURN jsonb_build_object('success',false,'error','This code has expired or is no longer valid. Request a new code.');
  END IF;
  UPDATE public.job_contact_challenges SET attempts=attempts+1 WHERE id=c.id;
  IF c.code_hash IS DISTINCT FROM p_code_hash THEN RETURN jsonb_build_object('success',false,'error','Incorrect code. Please try again.'); END IF;
  SELECT * INTO j FROM public.jobs WHERE id=p_job_id;
  IF NOT FOUND OR j.customer_phone IS DISTINCT FROM c.booking_phone THEN
    RETURN jsonb_build_object('success',false,'error','The booking contact has changed. Request a new code.');
  END IF;
  IF c.operation='add' AND (j.status IN ('COLLECTED','COMPLETED','CANCELLED') OR j.tracking_link_expires_at <= now()) THEN
    RETURN jsonb_build_object('success',false,'error','This repair has ended. Please message us for help.');
  END IF;
  IF c.operation='add' THEN
    INSERT INTO public.job_authorised_contacts(job_id,name,phone,receive_updates,consent_at,consent_version,consent_method)
      VALUES(c.job_id,c.name,c.phone,c.receive_updates,now(),'repair-progress-sms-v2','booking_sms_code')
      ON CONFLICT(job_id,phone) DO UPDATE SET name=excluded.name,receive_updates=excluded.receive_updates,
        consent_at=excluded.consent_at,consent_version=excluded.consent_version,consent_method=excluded.consent_method,revoked_at=NULL;
    IF c.receive_updates THEN
      INSERT INTO public.job_contact_updates(contact_id,job_id,job_status,status_at)
      SELECT id,c.job_id,j.status,coalesce(j.status_changed_at,j.created_at) FROM public.job_authorised_contacts WHERE job_id=c.job_id AND phone=c.phone ON CONFLICT DO NOTHING;
    END IF;
  ELSE
    UPDATE public.job_authorised_contacts SET revoked_at=now(),receive_updates=false WHERE job_id=c.job_id AND phone=c.phone;
  END IF;
  UPDATE public.job_contact_challenges SET used_at=now() WHERE id=c.id;
  INSERT INTO public.job_events(job_id,type,message,metadata) VALUES(c.job_id,'SYSTEM',
    CASE WHEN c.operation='add' THEN 'Customer authorised '||c.name||' ('||c.phone||') for repair progress'||CASE WHEN c.receive_updates THEN ' and automatic status texts.' ELSE ' enquiries only.' END
      ELSE 'Customer removed repair contact permission for '||c.phone||'.' END,
    jsonb_build_object('contact_permission',c.operation,'phone',c.phone,'receive_updates',c.receive_updates,'method','booking_sms_code','consent_version','repair-progress-sms-v2'));
  RETURN jsonb_build_object('success',true,'receiveUpdates',c.receive_updates);
END $$;
REVOKE ALL ON FUNCTION public.verify_job_contact_permission(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.verify_job_contact_permission(uuid,uuid,text) TO service_role;
CREATE TABLE IF NOT EXISTS public.job_contact_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid NOT NULL REFERENCES public.job_authorised_contacts(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  job_status text NOT NULL,
  status_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','queued','sent','skipped','failed')),
  attempts integer NOT NULL DEFAULT 0,
  attempted_at timestamptz,
  relay_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(contact_id,status_at,job_status)
);
ALTER TABLE public.job_contact_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_contact_updates FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.job_contact_updates TO service_role;
CREATE INDEX IF NOT EXISTS job_contact_updates_pending ON public.job_contact_updates(created_at) WHERE state='pending';
CREATE SCHEMA IF NOT EXISTS nfdr_private;
-- Staff RLS still controls the job update. This trigger alone may write the private outbox.
CREATE OR REPLACE FUNCTION nfdr_private.queue_job_contact_updates()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'jobs' OR TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Invalid trigger context'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.job_contact_updates(contact_id,job_id,job_status,status_at)
    SELECT id,NEW.id,NEW.status,coalesce(NEW.status_changed_at,now()) FROM public.job_authorised_contacts
      WHERE job_id=NEW.id AND receive_updates AND revoked_at IS NULL ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION nfdr_private.queue_job_contact_updates() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS queue_job_contact_updates ON public.jobs;
CREATE TRIGGER queue_job_contact_updates AFTER UPDATE OF status ON public.jobs FOR EACH ROW EXECUTE FUNCTION nfdr_private.queue_job_contact_updates();
-- Existing warranty screens already use these fields.
ALTER TABLE public.warranty_tickets
  ADD COLUMN IF NOT EXISTS suggested_jobs jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approval_notes text,
  ADD COLUMN IF NOT EXISTS requires_parts boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS parts_ordered_at timestamptz,
  ADD COLUMN IF NOT EXISTS parts_arrived_at timestamptz,
  ADD COLUMN IF NOT EXISTS decline_reason text;
UPDATE public.sms_templates SET body = replace(body,'Any issues at all, just reply here and we will sort it.',
  'Any issues, please reply with what is happening before bringing it back. Messaging first is usually quickest: we can advise you and arrange any parts before you make a trip.') WHERE key='AFTERCARE_CHECKIN';
UPDATE public.sms_templates SET body = replace(body,'If anything is not right, please text us — we will sort it.',
  'If anything is not right, please reply with the problem before bringing it back. Messaging first is usually quickest so we can advise you and arrange any parts before you make a trip.') WHERE key='POST_COLLECTION_REVIEW';
