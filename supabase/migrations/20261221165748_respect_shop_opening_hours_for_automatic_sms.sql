-- Scheduled customer messages use the repair app's live London opening hours.
-- Keep the existing 08:00–20:00 outer safety window and fail closed.
CREATE OR REPLACE FUNCTION public.automatic_sms_allowed(p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE plpgsql
STABLE STRICT
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  local_at timestamp := p_at AT TIME ZONE 'Europe/London';
  day_key text := to_char(local_at, 'YYYY-MM-DD');
  day_name text := (ARRAY['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'])[extract(isodow FROM local_at)::int];
  weekly jsonb;
  specials jsonb;
  effective jsonb;
  special_day jsonb;
  opens text;
  closes text;
BEGIN
  IF local_at::time < time '08:00' OR local_at::time >= time '20:00' THEN
    RETURN false;
  END IF;

  SELECT value::jsonb INTO weekly FROM public.admin_settings WHERE key = 'opening_hours';
  SELECT value::jsonb INTO specials FROM public.admin_settings WHERE key = 'special_dates';
  IF jsonb_typeof(weekly) IS DISTINCT FROM 'object'
     OR jsonb_typeof(specials) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;

  -- The application's date resolver gives special date ranges precedence.
  SELECT s INTO special_day
  FROM jsonb_array_elements(specials) WITH ORDINALITY AS items(s, ord)
  WHERE s->>'start' ~ '^\d{4}-\d{2}-\d{2}$'
    AND day_key >= s->>'start'
    AND day_key <= CASE WHEN s->>'end' ~ '^\d{4}-\d{2}-\d{2}$' AND s->>'end' >= s->>'start'
                        THEN s->>'end' ELSE s->>'start' END
  ORDER BY s->>'start', ord LIMIT 1;

  IF special_day IS NOT NULL THEN
    IF special_day->'closed' = 'true'::jsonb THEN RETURN false; END IF;
    effective := special_day;
  ELSE
    effective := weekly->day_name;
    IF effective->'isOpen' IS DISTINCT FROM 'true'::jsonb THEN RETURN false; END IF;
  END IF;

  opens := effective->>'open';
  closes := effective->>'close';
  IF opens IS NULL OR closes IS NULL
     OR opens !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     OR closes !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     OR opens >= closes THEN
    RETURN false;
  END IF;
  RETURN local_at::time >= opens::time AND local_at::time < closes::time;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
  RETURN false;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.automatic_sms_allowed(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.automatic_sms_allowed(timestamptz) TO service_role;
