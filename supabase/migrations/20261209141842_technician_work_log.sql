-- Private technician records. Customer access is only through a token-scoped
-- server route and requires an explicit publication for each entry/photo.
CREATE TABLE public.job_work_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('note','diagnosis','work_done','tests','aftercare','warranty')),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  photo_path text,
  author_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  CHECK (length(trim(body)) > 0 OR photo_path IS NOT NULL),
  CHECK (photo_path IS NULL OR photo_path ~ ('^' || job_id::text || '/[a-f0-9-]{36}\.(jpg|png|webp)$'))
);
CREATE INDEX job_work_entries_job_date ON public.job_work_entries(job_id,created_at DESC);
ALTER TABLE public.job_work_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_work_entries FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.job_work_entries TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('job-work-photos','job-work-photos',false,3145728,ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT(id) DO UPDATE SET public=false,file_size_limit=3145728,allowed_mime_types=EXCLUDED.allowed_mime_types;
-- Prevent broader policies for other buckets from opening this one.
CREATE POLICY job_work_photos_server_only ON storage.objects AS RESTRICTIVE FOR ALL TO anon,authenticated
USING (bucket_id <> 'job-work-photos') WITH CHECK (bucket_id <> 'job-work-photos');
