-- A new workshop visit keeps the same private link and all historical documents.
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS tracking_visit_started_at timestamptz;

CREATE OR REPLACE FUNCTION nfdr_private.keep_active_repair_tracking_open()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.status IS NOT NULL AND NEW.status NOT IN ('COLLECTED','COMPLETED','CANCELLED') THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD.status IN ('COLLECTED','COMPLETED','CANCELLED') AND NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO public.job_events(job_id,type,message,metadata) VALUES (
          NEW.id,'SYSTEM','Repair reopened for another visit; previous outcome retained in staff history',
          jsonb_build_object('previous_status',OLD.status,'repair_outcome',OLD.repair_outcome,
            'repair_agreed_at',OLD.repair_agreed_at,'repair_declined_at',OLD.repair_declined_at,
            'collected_at',OLD.collected_at,'closed_at',OLD.closed_at));
        NEW.tracking_visit_started_at := now();
        NEW.repair_outcome := CASE WHEN NEW.status IN ('READY_TO_COLLECT','IN_STORAGE') THEN NEW.repair_outcome ELSE NULL END;
        NEW.repair_agreed_at := NULL;
        NEW.repair_declined_at := NULL;
        NEW.customer_arrived_at := NULL;
      END IF;
    END IF;
    NEW.closed_at := NULL;
    NEW.collected_at := NULL;
    NEW.tracking_link_expires_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION nfdr_private.keep_active_repair_tracking_open() FROM PUBLIC,anon,authenticated,service_role;

-- Recover a visit boundary for already reopened jobs. Preserve financial records,
-- completed jobs, existing documents and any approval made during the new visit.
WITH last_end AS (
  SELECT j.id,max(e.created_at) AS ended_at
  FROM public.jobs j JOIN public.job_events e ON e.job_id=j.id
  WHERE j.status NOT IN ('COLLECTED','COMPLETED','CANCELLED') AND j.tracking_visit_started_at IS NULL
    AND e.type='STATUS_CHANGE' AND e.message ~ '^Status changed to (Collected|Completed|Cancelled)(\s*-|$)'
  GROUP BY j.id
), starts AS (
  SELECT x.id,coalesce(min(e.created_at),j.status_changed_at) AS started_at
  FROM last_end x JOIN public.jobs j ON j.id=x.id
  LEFT JOIN public.job_events e ON e.job_id=x.id AND e.type='STATUS_CHANGE' AND e.created_at>x.ended_at
  GROUP BY x.id,j.status_changed_at
), saved AS (
  INSERT INTO public.job_events(job_id,type,message,metadata)
  SELECT j.id,'SYSTEM','Current return visit identified; previous outcome retained in staff history',
    jsonb_build_object('repair_outcome',j.repair_outcome,'repair_agreed_at',j.repair_agreed_at,
      'repair_declined_at',j.repair_declined_at,'visit_started_at',s.started_at)
  FROM starts s JOIN public.jobs j ON j.id=s.id WHERE s.started_at IS NOT NULL RETURNING job_id
)
UPDATE public.jobs j SET tracking_visit_started_at=s.started_at,
  repair_agreed_at=CASE WHEN j.repair_agreed_at<s.started_at THEN NULL ELSE j.repair_agreed_at END,
  repair_declined_at=CASE WHEN j.repair_declined_at<s.started_at THEN NULL ELSE j.repair_declined_at END,
  repair_outcome=NULL,customer_arrived_at=NULL
FROM starts s JOIN saved a ON a.job_id=s.id WHERE j.id=s.id;
