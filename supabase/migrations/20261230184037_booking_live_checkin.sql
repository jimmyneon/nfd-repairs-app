create table if not exists public.booking_checkin_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  sequence bigint not null check (sequence >= 0),
  step smallint not null,
  total smallint not null check (total in (4, 5)),
  stage text not null check (stage in ('filling','submitting','complete')),
  job_id uuid references public.jobs(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (user_id, session_id),
  check (step between 1 and total),
  check (stage = 'complete' or job_id is null)
);
create index if not exists booking_checkin_sessions_recent_idx on public.booking_checkin_sessions (user_id, updated_at desc);
alter table public.booking_checkin_sessions enable row level security;
revoke all on public.booking_checkin_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.booking_checkin_sessions to service_role;

create table if not exists public.booking_checkin_alert_devices (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  updated_at timestamptz not null default now()
);
create index if not exists booking_checkin_alert_devices_user_idx on public.booking_checkin_alert_devices (user_id);
alter table public.booking_checkin_alert_devices enable row level security;
revoke all on public.booking_checkin_alert_devices from public, anon, authenticated;
grant select, insert, update, delete on public.booking_checkin_alert_devices to service_role;

-- Atomic, monotonic updates. A completed booking is terminal, even if a
-- heartbeat sent before the submission reaches the server afterwards.
create or replace function public.record_booking_checkin(
  p_user_id uuid, p_session_id uuid, p_sequence bigint, p_step smallint,
  p_total smallint, p_stage text, p_job_id uuid default null
) returns boolean
language sql security invoker set search_path = ''
as $$
  with changed as (
    insert into public.booking_checkin_sessions as s
      (user_id, session_id, sequence, step, total, stage, job_id, updated_at)
    values (p_user_id, p_session_id, p_sequence, p_step, p_total, p_stage, p_job_id, now())
    on conflict (user_id, session_id) do update
      set sequence = excluded.sequence, step = excluded.step, total = excluded.total,
          stage = excluded.stage, job_id = excluded.job_id, updated_at = now()
      where s.stage <> 'complete' and
        (excluded.stage = 'complete' or excluded.sequence > s.sequence)
    returning 1
  )
  select exists(select 1 from changed);
$$;
revoke all on function public.record_booking_checkin(uuid,uuid,bigint,smallint,smallint,text,uuid) from public, anon, authenticated;
grant execute on function public.record_booking_checkin(uuid,uuid,bigint,smallint,smallint,text,uuid) to service_role;
