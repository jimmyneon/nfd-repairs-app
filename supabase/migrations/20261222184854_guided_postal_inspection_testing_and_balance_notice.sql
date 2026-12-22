alter table public.hdmi_bookings add column if not exists console_serial text, add column if not exists inspection_checklist jsonb, add column if not exists testing_started_at timestamptz;
create or replace function public.postal_repair_evidence(p_job_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'inspectionPhoto', exists(select 1 from public.job_work_entries e join storage.objects o on o.bucket_id='job-work-photos' and o.name=e.photo_path where e.job_id=p_job_id and e.category='diagnosis'),
    'inspectionReport', exists(select 1 from public.job_diagnostic_reports r where r.job_id=p_job_id and nullif(btrim(r.report_text),'') is not null),
    'inspectionSaved', b.inspection_checklist is not null,
    'serial', b.console_serial, 'checklist', b.inspection_checklist,
    'testingStarted', b.testing_started_at is not null,
    'testPhotos', (select count(*) from public.job_work_entries e join storage.objects o on o.bucket_id='job-work-photos' and o.name=e.photo_path where e.job_id=p_job_id and e.category='tests'),
    'selectedTestPhotos', (select count(*) from public.job_work_entries e join storage.objects o on o.bucket_id='job-work-photos' and o.name=e.photo_path where e.job_id=p_job_id and e.category='tests' and e.published_at is not null),
    'paid', b.paid_pence, 'total', b.total_pence
  ) from public.hdmi_bookings b join public.jobs j on j.id=b.job_id and j.source='hdmi_repair_uk' where b.job_id=p_job_id;
$$;
create or replace function public.postal_require_repair_evidence()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare evidence jsonb;
begin
  if new.source is distinct from 'hdmi_repair_uk' or new.status is not distinct from old.status then return new; end if;
  if (old.status::text='DIAGNOSTIC' and new.status::text<>'CANCELLED') or new.status::text='IN_REPAIR' or (new.status::text='READY_TO_COLLECT' and new.repair_outcome::text='repaired') then
    evidence:=public.postal_repair_evidence(new.id);
    if not coalesce((evidence->>'inspectionPhoto')::boolean,false) or not coalesce((evidence->>'inspectionReport')::boolean,false) or not coalesce((evidence->>'inspectionSaved')::boolean,false) then
      raise exception 'Complete incoming inspection, including serial, condition checklist, report and photo(s), before continuing.' using errcode='23514';
    end if;
  end if;
  if new.status::text='READY_TO_COLLECT' and new.repair_outcome::text='repaired' then
    if not coalesce((evidence->>'testingStarted')::boolean,false) or coalesce((evidence->>'selectedTestPhotos')::integer,0)<>1 then
      raise exception 'Complete final testing and select exactly one uploaded proof photo for customer tracking.' using errcode='23514';
    end if;
  end if;
  return new;
end;
$$;
create or replace function public.postal_balance_app_notification()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.job_id is not null and new.testing_completed_at is not null and new.cancelled_at is null and new.dispatched_at is null
  and old.paid_pence<old.total_pence and new.paid_pence>=new.total_pence and new.paid_pence>old.paid_pence
  and exists(select 1 from public.jobs where id=new.job_id and source='hdmi_repair_uk') then
    insert into public.notifications(type,title,body,job_id,link) values ('STATUS_UPDATE','PS5 postal balance paid','Payment received — choose return postage for '||new.reference,new.job_id,'/app/jobs/'||new.job_id::text);
  end if;
  return new;
end;
$$;
revoke all on function public.postal_balance_app_notification() from public,anon,authenticated;
grant execute on function public.postal_balance_app_notification() to service_role;
create trigger postal_balance_app_notification after update of paid_pence on public.hdmi_bookings for each row execute function public.postal_balance_app_notification();
