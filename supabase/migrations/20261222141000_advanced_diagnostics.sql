-- Keep advanced diagnostics inside the existing DIAGNOSTIC workflow.
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS advanced_diagnostic_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS advanced_diagnostic_stage text
    CHECK (advanced_diagnostic_stage IN ('fault_identification','component_investigation','awaiting_components','component_testing','further_investigation','viability_review')),
  ADD COLUMN IF NOT EXISTS advanced_diagnostic_review_by date,
  ADD COLUMN IF NOT EXISTS diagnostic_stop_requested_at timestamptz;

-- The next diagnostic episode starts clean; previously published notes and
-- request/acknowledgement events remain in the repair history.
CREATE OR REPLACE FUNCTION nfdr_private.reset_advanced_diagnostics()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.status = 'DIAGNOSTIC' AND OLD.status IS DISTINCT FROM NEW.status
     AND OLD.status NOT IN ('PARTS_ORDERED','PARTS_ARRIVED','AWAITING_WORKSHOP','DELAYED','AWAITING_CUSTOMER') THEN
    NEW.advanced_diagnostic_started_at := NULL;
    NEW.advanced_diagnostic_stage := NULL;
    NEW.advanced_diagnostic_review_by := NULL;
  END IF;
  -- An unhandled stop request remains visible even if staff change status.
  -- A new workshop visit after collection/cancellation starts clean.
  IF NEW.tracking_visit_started_at IS DISTINCT FROM OLD.tracking_visit_started_at THEN
    NEW.advanced_diagnostic_started_at := NULL;
    NEW.advanced_diagnostic_stage := NULL;
    NEW.advanced_diagnostic_review_by := NULL;
    NEW.diagnostic_stop_requested_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION nfdr_private.reset_advanced_diagnostics() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS reset_advanced_diagnostics ON public.jobs;
CREATE TRIGGER reset_advanced_diagnostics BEFORE UPDATE OF status, tracking_visit_started_at ON public.jobs
FOR EACH ROW EXECUTE FUNCTION nfdr_private.reset_advanced_diagnostics();

-- A single transaction publishes the explicitly customer-facing note and
-- saves the selected sub-stage. No status change, notification or SMS.
CREATE OR REPLACE FUNCTION public.save_advanced_diagnostic_update(
  p_job_id uuid, p_expected_status_changed_at timestamptz, p_stage text,
  p_body text, p_author text, p_request_id uuid, p_review_by date DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE j public.jobs%ROWTYPE; stamp timestamptz := clock_timestamp(); started timestamptz;
BEGIN
  IF p_stage IS NULL OR p_stage NOT IN ('fault_identification','component_investigation','awaiting_components','component_testing','further_investigation','viability_review')
     OR p_body IS NULL OR length(trim(p_body)) NOT BETWEEN 1 AND 10000 OR p_author IS NULL OR p_request_id IS NULL
  THEN RETURN 'invalid'; END IF;
  SELECT * INTO j FROM public.jobs WHERE id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF j.status <> 'DIAGNOSTIC' OR j.status_changed_at IS DISTINCT FROM p_expected_status_changed_at
     OR (j.repair_agreed_at IS NOT NULL AND (j.tracking_visit_started_at IS NULL OR j.repair_agreed_at >= j.tracking_visit_started_at))
  THEN RETURN 'unavailable'; END IF;
  IF EXISTS(SELECT 1 FROM public.job_work_entries WHERE id=p_request_id AND job_id=p_job_id) THEN RETURN 'ok'; END IF;
  IF j.diagnostic_stop_requested_at IS NOT NULL THEN RETURN 'stop_pending'; END IF;
  started := coalesce(j.advanced_diagnostic_started_at, greatest(j.status_changed_at,j.tracking_visit_started_at),stamp);
  IF p_review_by IS NOT NULL AND (
    p_review_by <= greatest((started AT TIME ZONE 'Europe/London')::date + 28,j.advanced_diagnostic_review_by,(stamp AT TIME ZONE 'Europe/London')::date)
  ) THEN RETURN 'invalid_review'; END IF;
  UPDATE public.jobs SET advanced_diagnostic_started_at=started,
    advanced_diagnostic_stage=p_stage,
    advanced_diagnostic_review_by=coalesce(p_review_by,j.advanced_diagnostic_review_by) WHERE id=p_job_id;
  INSERT INTO public.job_work_entries(id,job_id,category,body,author_email,created_at,updated_at,published_at)
  VALUES(p_request_id,p_job_id,'diagnosis',trim(p_body),p_author,stamp,stamp,stamp);
  INSERT INTO public.job_events(job_id,type,message) VALUES(p_job_id,'NOTE','Advanced diagnostic progress shared on tracking');
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.save_advanced_diagnostic_update(uuid,timestamptz,text,text,text,uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_advanced_diagnostic_update(uuid,timestamptz,text,text,text,uuid,date) TO service_role;

-- A request is informational, not a cancellation or payment/collection action.
-- Lock the job and check the episode at the point of writing; retry is idempotent.
CREATE OR REPLACE FUNCTION public.request_diagnostic_stop(p_token text,p_expected_status_changed_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
  IF p_token IS NULL OR length(p_token) NOT BETWEEN 10 AND 64 THEN RETURN 'invalid'; END IF;
  SELECT * INTO j FROM public.jobs WHERE tracking_token=p_token FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF j.status <> 'DIAGNOSTIC' OR j.status_changed_at IS DISTINCT FROM p_expected_status_changed_at
    OR (j.repair_agreed_at IS NOT NULL AND (j.tracking_visit_started_at IS NULL OR j.repair_agreed_at >= j.tracking_visit_started_at))
  THEN RETURN 'unavailable'; END IF;
  IF j.diagnostic_stop_requested_at IS NOT NULL THEN RETURN 'ok'; END IF;
  UPDATE public.jobs SET diagnostic_stop_requested_at=clock_timestamp() WHERE id=j.id;
  INSERT INTO public.job_events(job_id,type,message) VALUES(j.id,'SYSTEM','Customer requested that diagnostic work be discontinued; confirm charges and collection arrangements before closing.');
  INSERT INTO public.notifications(type,title,body,job_id,link) VALUES(
    'ACTION_REQUIRED','Diagnostic discontinuation requested','A customer has asked us to stop diagnostic work. Check the repair before continuing.',j.id,'/app/jobs/' || j.id::text);
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.request_diagnostic_stop(text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.request_diagnostic_stop(text,timestamptz) TO service_role;

-- Staff clear the pending request only once the customer's wishes are confirmed.
CREATE OR REPLACE FUNCTION public.resolve_diagnostic_stop(p_job_id uuid,p_expected_request_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  UPDATE public.jobs SET diagnostic_stop_requested_at=NULL
    WHERE id=p_job_id AND diagnostic_stop_requested_at=p_expected_request_at;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  INSERT INTO public.job_events(job_id,type,message) VALUES(p_job_id,'SYSTEM','Diagnostic discontinuation request handled by staff');
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.resolve_diagnostic_stop(uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_diagnostic_stop(uuid,timestamptz) TO service_role;
