-- Staff push preferences, delivery receipts and an outbox for database-originated alerts.
alter table public.booking_checkin_alert_devices
  add column if not exists enabled boolean not null default true,
  add column if not exists preferences jsonb not null default '{}'::jsonb,
  add column if not exists legacy_fallback boolean not null default true,
  add column if not exists expired_at timestamptz;

create table if not exists public.staff_push_delivery_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  category text not null,
  channel text not null check (channel in ('web-push','nf-hub','macrodroid')),
  status text not null check (status in ('pending','accepted','failed','suppressed','unavailable')),
  error_code text,
  created_at timestamptz not null default now(),
  displayed_at timestamptz,
  opened_at timestamptz
);
create index if not exists staff_push_delivery_log_recent_idx on public.staff_push_delivery_log(created_at desc);
alter table public.staff_push_delivery_log enable row level security;
revoke all on public.staff_push_delivery_log from public, anon, authenticated;
grant select,insert,update,delete on public.staff_push_delivery_log to service_role;

create table if not exists public.staff_push_outbox (
  notification_id uuid primary key references public.notifications(id) on delete cascade,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  finished_at timestamptz,
  outcome text
);
create index if not exists staff_push_outbox_due_idx on public.staff_push_outbox(next_attempt_at) where finished_at is null;
alter table public.staff_push_outbox enable row level security;
revoke all on public.staff_push_outbox from public, anon, authenticated;
grant select,insert,update,delete on public.staff_push_outbox to service_role;

-- These event types have no direct application push sender. The outbox
-- preserves database notifications without sending normal status noise.
-- Direct SMS, warranty, payments and quote-reminder paths are not queued twice.
create schema if not exists private;
create or replace function private.queue_staff_push_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.type in ('STATUS_UPDATE','JOB_UPDATE','INTAKE_COMPLETED','QUOTE_ACTION',
    'QUOTE_OPTIONS_UPDATED','QUOTE_APPROVED','QUOTE_ACCEPTED','ENQUIRY_ACCEPTED',
    'QUOTE_DECLINED','ENQUIRY_UPDATE','PARTS_ARRIVED','READY_TO_COLLECT') then
    insert into public.staff_push_outbox(notification_id) values(new.id) on conflict do nothing;
  end if;
  return new;
exception when others then
  -- Never break a repair transaction on account of an optional alert.
  raise warning 'Staff push outbox unavailable';
  return new;
end $$;
revoke all on function private.queue_staff_push_notification() from public, anon, authenticated;
drop trigger if exists trigger_send_push_on_notification on public.notifications;
drop trigger if exists queue_staff_push_notification on public.notifications;
create trigger queue_staff_push_notification after insert on public.notifications
for each row execute function private.queue_staff_push_notification();

create or replace function public.claim_staff_push_outbox(p_limit integer default 15)
returns table(notification_id uuid, attempts integer)
language sql security invoker set search_path = '' as $$
  with due as (
    select q.notification_id from public.staff_push_outbox q
    where q.finished_at is null and q.attempts < 3
      and q.next_attempt_at <= now() and (q.lease_until is null or q.lease_until < now())
      and q.created_at > now() - interval '1 day'
    order by q.created_at
    limit greatest(1, least(p_limit, 30)) for update skip locked
  ), claimed as (
    update public.staff_push_outbox q set lease_until=now()+interval '2 minutes', attempts=q.attempts+1
    from due where q.notification_id=due.notification_id
    returning q.notification_id, q.attempts
  ) select * from claimed;
$$;
revoke all on function public.claim_staff_push_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_staff_push_outbox(integer) to service_role;

-- The existing Vercel cron credential is accessed within the database,
-- never exposed in a pg_net request queue or written to source code.
create or replace function private.run_staff_push_outbox()
returns void language plpgsql security invoker set search_path = '' as $$
declare v_secret text; v_status integer;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name='nfdr_ai_call_cron_secret';
  if v_secret is null or length(v_secret)<24 then raise exception 'Staff push cron credential missing'; end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT','45');
  perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT','8');
  select status into v_status from extensions.http((
    'POST','https://nfd-repairs-app.vercel.app/api/notifications/drain',
    array[extensions.http_header('Authorization','Bearer '||v_secret)],'application/json','{}'
  )::extensions.http_request);
  if v_status < 200 or v_status >= 300 then raise exception 'Staff push drain HTTP %',v_status; end if;
end $$;
revoke all on function private.run_staff_push_outbox() from public, anon, authenticated;
-- Schedule separately after application deployment; cleanup is safe immediately.
select cron.schedule('staff-push-history-retention','17 3 * * *',
  $$delete from public.staff_push_delivery_log where created_at < now()-interval '90 days';
    delete from public.staff_push_outbox where created_at < now()-interval '7 days'$$);
