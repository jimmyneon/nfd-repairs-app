create or replace function public.postal_repair_evidence(p_job_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'inspectionPhoto', exists(select 1 from public.job_work_entries e join storage.objects o on o.bucket_id='job-work-photos' and o.name=e.photo_path where e.job_id=p_job_id and e.category='diagnosis'),
    'inspectionReport', exists(select 1 from public.job_diagnostic_reports r where r.job_id=p_job_id and nullif(btrim(r.report_text),'') is not null),
    'testPhotos', (select count(*) from public.job_work_entries e join storage.objects o on o.bucket_id='job-work-photos' and o.name=e.photo_path where e.job_id=p_job_id and e.category='tests'),
    'selectedTestPhotos', (select count(*) from public.job_work_entries e join storage.objects o on o.bucket_id='job-work-photos' and o.name=e.photo_path where e.job_id=p_job_id and e.category='tests' and e.published_at is not null)
  )
  where exists(select 1 from public.jobs j where j.id=p_job_id and j.source='hdmi_repair_uk');
$$;
revoke all on function public.postal_repair_evidence(uuid) from public,anon,authenticated;
grant execute on function public.postal_repair_evidence(uuid) to service_role;

create or replace function public.postal_select_test_photo(p_job_id uuid,p_entry_id uuid,p_updated_at timestamptz)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare stamp timestamptz:=clock_timestamp();
begin
  perform 1 from public.jobs where id=p_job_id and source='hdmi_repair_uk' for update;
  if not found then return false; end if;
  update public.job_work_entries e set published_at=stamp,updated_at=stamp
  where e.job_id=p_job_id and e.id=p_entry_id and e.updated_at=p_updated_at and e.category='tests'
    and exists(select 1 from storage.objects o where o.bucket_id='job-work-photos' and o.name=e.photo_path);
  if not found then return false; end if;
  update public.job_work_entries set published_at=null,updated_at=stamp
    where job_id=p_job_id and id<>p_entry_id and category='tests' and published_at is not null;
  return true;
end;
$$;
revoke all on function public.postal_select_test_photo(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.postal_select_test_photo(uuid,uuid,timestamptz) to service_role;

create or replace function public.postal_require_repair_evidence()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare evidence jsonb;
begin
  if new.source is distinct from 'hdmi_repair_uk' or new.status is not distinct from old.status then return new; end if;
  if old.status::text='DIAGNOSTIC' and new.status::text<>'CANCELLED' then
    evidence:=public.postal_repair_evidence(new.id);
    if not coalesce((evidence->>'inspectionPhoto')::boolean,false) or not coalesce((evidence->>'inspectionReport')::boolean,false) then
      raise exception 'Save an inspection photo and inspection report before leaving inspection.' using errcode='23514';
    end if;
  end if;
  if new.status::text='READY_TO_COLLECT' and new.repair_outcome::text='repaired' then
    evidence:=public.postal_repair_evidence(new.id);
    if coalesce((evidence->>'selectedTestPhotos')::integer,0)<>1 then
      raise exception 'Upload a functionality test photo and select exactly one for customer tracking.' using errcode='23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.postal_require_repair_evidence() from public,anon,authenticated;
grant execute on function public.postal_require_repair_evidence() to service_role;
create trigger postal_require_repair_evidence before update of status on public.jobs for each row execute function public.postal_require_repair_evidence();
