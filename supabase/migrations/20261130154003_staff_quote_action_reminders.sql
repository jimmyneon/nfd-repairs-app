-- Staff-only reminder state. Customer messaging/reminder columns are untouched.
create schema if not exists nfdr_private;
create table nfdr_private.staff_quote_reminders (
  enquiry_id uuid primary key references public.enquiries(id) on delete cascade,
  version uuid not null default gen_random_uuid(),
  notification_id uuid not null default gen_random_uuid(),
  kind text not null check (kind in ('accepted','review')),
  due_at timestamptz not null default now(),
  claimed_at timestamptz,
  claim_token uuid,
  last_sent_at timestamptz,
  reminder_count integer not null default 0
);
alter table nfdr_private.staff_quote_reminders enable row level security;
revoke all on nfdr_private.staff_quote_reminders from public, anon, authenticated, service_role;

-- Runs only as a row trigger after the existing customer-activity trigger.
-- Definer rights allow an authorised staff update to maintain private queue state.
create function nfdr_private.queue_staff_quote_reminder() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_notification uuid; v_secret text;
begin
  if new.enquiry_type is distinct from 'repair_quote' or new.staff_handled_at is not null
     or new.status = 'rejected' or coalesce(new.converted_to_job,false) or new.converted_job_id is not null then
    delete from nfdr_private.staff_quote_reminders where enquiry_id=new.id returning notification_id into v_notification;
    if v_notification is not null then update public.notifications set is_read=true where id=v_notification; end if;
    return new;
  end if;
  if tg_op='UPDATE' and row(new.status,new.customer_activity_at,new.staff_review_requested_at,new.staff_handled_at,
      new.quoted_price,new.proceed_with_repair,new.repair_reserved,new.quote_sent_at,new.responded_at,new.converted_to_job,new.converted_job_id)
    is not distinct from row(old.status,old.customer_activity_at,old.staff_review_requested_at,old.staff_handled_at,
      old.quoted_price,old.proceed_with_repair,old.repair_reserved,old.quote_sent_at,old.responded_at,old.converted_to_job,old.converted_job_id) then return new; end if;
  insert into nfdr_private.staff_quote_reminders(enquiry_id,kind) values(new.id,
    case when new.status in ('approved','converted') or coalesce(new.proceed_with_repair,false) or coalesce(new.repair_reserved,false) then 'accepted' else 'review' end)
  on conflict(enquiry_id) do update set version=gen_random_uuid(),kind=excluded.kind,due_at=clock_timestamp(),
    claim_token=null,claimed_at=null,last_sent_at=null,reminder_count=0;
  -- pg_net dispatches after commit; failures never roll back the customer request.
  -- The minute scheduler remains the retry path if immediate dispatch is unavailable.
  begin
    select decrypted_secret into v_secret from vault.decrypted_secrets where name='nfdr_invoice_cron_secret' limit 1;
    if v_secret is not null then
      perform net.http_post(url:='https://nfd-repairs-app.vercel.app/api/enquiries/staff-reminders',
        headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_secret),body:='{}'::jsonb,timeout_milliseconds:=60000);
    end if;
  exception when others then null;
  end;
  return new;
end $$;
revoke all on function nfdr_private.queue_staff_quote_reminder() from public, anon, authenticated, service_role;
create trigger queue_staff_quote_reminder after insert or update on public.enquiries
  for each row execute function nfdr_private.queue_staff_quote_reminder();

-- Service-only RPCs are the sole application access to private queue state.
create function public.claim_staff_quote_reminders(p_repeat_allowed boolean default false)
returns table(enquiry_id uuid,notification_id uuid,kind text,claim_token uuid)
language plpgsql security definer set search_path = '' as $$
declare v_token uuid := gen_random_uuid();
begin
  if not pg_try_advisory_xact_lock(846215901) then return; end if;
  if exists(select 1 from nfdr_private.staff_quote_reminders where claimed_at > now()-interval '2 minutes') then return; end if;
  return query with due as (
    select r.enquiry_id from nfdr_private.staff_quote_reminders r
    where r.due_at<=now() and (r.claimed_at is null or r.claimed_at<now()-interval '2 minutes')
      and (p_repeat_allowed or r.reminder_count=0)
    order by case when r.kind='accepted' then 0 else 1 end,r.due_at limit 100 for update skip locked
  ) update nfdr_private.staff_quote_reminders r set claimed_at=now(),claim_token=v_token from due
    where r.enquiry_id=due.enquiry_id returning r.enquiry_id,r.notification_id,r.kind,r.claim_token;
end $$;
revoke all on function public.claim_staff_quote_reminders(boolean) from public,anon,authenticated;
grant execute on function public.claim_staff_quote_reminders(boolean) to service_role;

create function public.finish_staff_quote_reminders(p_claim_token uuid,p_enquiry_ids uuid[],p_outcome text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome='cancel' then
    with removed as (delete from nfdr_private.staff_quote_reminders where claim_token=p_claim_token and enquiry_id=any(p_enquiry_ids) returning notification_id)
      update public.notifications set is_read=true where id in (select notification_id from removed);
  elsif p_outcome='sent' then
    update nfdr_private.staff_quote_reminders set last_sent_at=clock_timestamp(),reminder_count=reminder_count+1,
      due_at=clock_timestamp()+case when kind='accepted' then interval '10 minutes' else interval '1 hour' end,claimed_at=null,claim_token=null
      where claim_token=p_claim_token and enquiry_id=any(p_enquiry_ids);
  elsif p_outcome='retry' then
    update nfdr_private.staff_quote_reminders set due_at=clock_timestamp()+interval '5 minutes',claimed_at=null,claim_token=null
      where claim_token=p_claim_token and enquiry_id=any(p_enquiry_ids);
  else raise exception 'Invalid reminder outcome'; end if;
end $$;
revoke all on function public.finish_staff_quote_reminders(uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.finish_staff_quote_reminders(uuid,uuid[],text) to service_role;

-- Existing outstanding quotes are reviewed by the worker before any delivery.
insert into nfdr_private.staff_quote_reminders(enquiry_id,kind)
select id,case when status in ('approved','converted') or coalesce(proceed_with_repair,false) or coalesce(repair_reserved,false) then 'accepted' else 'review' end
from public.enquiries where enquiry_type='repair_quote' and staff_handled_at is null and status<>'rejected'
  and not coalesce(converted_to_job,false) and converted_job_id is null;

notify pgrst, 'reload schema';
