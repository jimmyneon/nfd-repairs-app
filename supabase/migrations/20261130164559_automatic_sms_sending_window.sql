-- A shared database gate for automatic customer SMS. Use London civil time
-- so Sunday and the 08:00/20:00 boundaries hold across GMT/BST changes.
CREATE OR REPLACE FUNCTION public.automatic_sms_allowed(p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE STRICT
SET search_path = pg_catalog
AS $$
  SELECT extract(isodow FROM p_at AT TIME ZONE 'Europe/London') <> 7
     AND (p_at AT TIME ZONE 'Europe/London')::time >= time '08:00'
     AND (p_at AT TIME ZONE 'Europe/London')::time < time '20:00';
$$;
REVOKE ALL ON FUNCTION public.automatic_sms_allowed(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automatic_sms_allowed(timestamptz) TO service_role;

-- Leave the existing endpoint functions and their secret configuration alone.
-- A skipped cron tick does not claim, send, cancel or mark any message complete.
DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('send-collection-reminders-daily','send_collection_reminders'),
    ('send-collection-sms-every-15-min','send_scheduled_collection_sms'),
    ('drain-pending-sms-every-5-min','drain_pending_sms'),
    ('send-quote-plan-reminders-every-15-min','send_quote_plan_reminders'),
    ('send-intake-reminders-daily','send_intake_reminders'),
    ('auto-parts-ordered-every-15-min','auto_parts_ordered_cron')
  ) AS jobs(job_name,function_name)
  LOOP
    PERFORM cron.alter_job(job_id := jobid,
      command := format('SELECT public.%I() WHERE public.automatic_sms_allowed(now());',item.function_name))
    FROM cron.job WHERE jobname = item.job_name;
  END LOOP;
END $$;
