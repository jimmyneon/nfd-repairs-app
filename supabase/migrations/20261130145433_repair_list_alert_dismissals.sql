-- Notification preferences only: hiding an event never alters a repair/enquiry.
create table if not exists public.staff_alert_dismissals (
  user_id uuid not null references auth.users(id) on delete cascade,
  alert_id text not null check (octet_length(alert_id) between 1 and 2000),
  dismissed_at timestamptz not null default now(),
  primary key (user_id, alert_id)
);

alter table public.staff_alert_dismissals enable row level security;
revoke all on public.staff_alert_dismissals from anon, authenticated;
grant select, insert, delete on public.staff_alert_dismissals to authenticated;
grant all on public.staff_alert_dismissals to service_role;

create policy "Read own dismissed repair alerts" on public.staff_alert_dismissals
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Dismiss own repair alerts" on public.staff_alert_dismissals
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Restore own repair alerts" on public.staff_alert_dismissals
  for delete to authenticated using ((select auth.uid()) = user_id);
