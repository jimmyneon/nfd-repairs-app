-- Preserve published snapshots while allowing staff to stop customer access.
ALTER TABLE public.job_diagnostic_reports ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;
