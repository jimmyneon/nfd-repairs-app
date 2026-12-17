-- Fix the hourly close task to handle historical quick logs that were returned
-- to COLLECTED without clearing their pre-existing closing timestamps.
CREATE OR REPLACE FUNCTION public.auto_close_collected_jobs()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  WITH candidates AS (
    SELECT j.id, j.closed_at AS original_closed_at, j.collected_at AS original_collected_at,
      CASE WHEN j.source = 'staff_quick_log' AND j.closed_at IS NOT NULL
                 AND j.collected_at > j.closed_at
           THEN COALESCE(
             (SELECT max(e.created_at) FROM public.job_events e
              WHERE e.job_id = j.id AND e.type = 'STATUS_CHANGE'
                AND e.message = 'Status changed to Collected' AND e.created_at <= j.closed_at),
             j.closed_at)
           ELSE j.collected_at END AS corrected_collected_at
    FROM public.jobs j
    WHERE j.status = 'COLLECTED'
      AND COALESCE(j.collected_at, j.status_changed_at, j.updated_at, j.created_at) < now() - interval '3 days'
    FOR UPDATE OF j
  ), closed AS (
    UPDATE public.jobs j SET status = 'COMPLETED',
      closed_at = COALESCE(c.original_closed_at, now()),
      collected_at = c.corrected_collected_at
    FROM candidates c
    WHERE j.id = c.id AND j.status = 'COLLECTED'
    RETURNING j.id, c.original_closed_at, c.original_collected_at, j.collected_at
  )
  INSERT INTO public.job_events(job_id, type, message, metadata)
  SELECT id, 'SYSTEM',
    CASE WHEN original_closed_at IS NULL THEN 'Job automatically closed 3 days after collection'
    ELSE 'Previously closed job restored to completed by collection cleanup' END,
    jsonb_build_object('previous_status','COLLECTED','previous_closed_at',original_closed_at,
      'previous_collected_at',original_collected_at,'collected_at',collected_at)
  FROM closed;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.auto_close_collected_jobs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_close_collected_jobs() TO service_role;
