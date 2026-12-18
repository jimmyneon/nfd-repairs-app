-- Scheduled AI outbound calls — 15-minute dispatch via pg_cron.
-- Vercel Hobby crons can't run sub-daily, so the queue drain lives here like
-- the other frequent jobs.
-- Prerequisite: store the existing Vercel CRON_SECRET in Supabase Vault under
-- nfdr_ai_call_cron_secret. Never put its value in this repository.
-- Uses the existing pg_cron and http extensions.
CREATE OR REPLACE FUNCTION public.run_scheduled_ai_calls()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_secret text;
  v_response extensions.http_response;
BEGIN
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets
    WHERE name = 'nfdr_ai_call_cron_secret';
  IF v_secret IS NULL OR length(v_secret) < 24 THEN
    RAISE EXCEPTION 'AI call scheduler credential is missing';
  END IF;
  PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT', '30');
  PERFORM extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '10');
  SELECT * INTO v_response FROM extensions.http((
    'POST',
    'https://nfd-repairs-app.vercel.app/api/jobs/run-scheduled-ai-calls',
    ARRAY[extensions.http_header('Authorization', 'Bearer ' || v_secret)],
    'application/json', '{}'
  )::extensions.http_request);
  IF v_response.status <> 200 THEN
    RAISE EXCEPTION 'Scheduled AI call runner returned HTTP %', v_response.status;
  END IF;
  RETURN v_response.content::jsonb;
END;
$$;
-- Only the database scheduler/owner can call this. It is not a public RPC.
REVOKE ALL ON FUNCTION public.run_scheduled_ai_calls() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule(
  'scheduled-ai-calls-every-15-min',
  '*/15 * * * *',
  'SELECT public.run_scheduled_ai_calls();'
);
