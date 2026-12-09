-- An active/reopened repair must never inherit the last visit's closure or expiry.
CREATE SCHEMA IF NOT EXISTS nfdr_private;
CREATE OR REPLACE FUNCTION nfdr_private.keep_active_repair_tracking_open()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.status IS NOT NULL AND NEW.status NOT IN ('COLLECTED','COMPLETED','CANCELLED') THEN
    NEW.closed_at:=NULL;
    NEW.collected_at:=NULL;
    NEW.tracking_link_expires_at:=NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION nfdr_private.keep_active_repair_tracking_open() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS keep_active_repair_tracking_open ON public.jobs;
CREATE TRIGGER keep_active_repair_tracking_open
BEFORE INSERT OR UPDATE OF status,closed_at,collected_at,tracking_link_expires_at ON public.jobs
FOR EACH ROW EXECUTE FUNCTION nfdr_private.keep_active_repair_tracking_open();
UPDATE public.jobs SET closed_at=NULL,collected_at=NULL,tracking_link_expires_at=NULL
WHERE status NOT IN ('COLLECTED','COMPLETED','CANCELLED')
  AND (closed_at IS NOT NULL OR collected_at IS NOT NULL OR tracking_link_expires_at IS NOT NULL);
