-- Physical quantity still changes only through the existing stock workflow.
alter table public.jobs add column held_screen_id uuid references public.stock_items(id) on delete set null;
create index jobs_held_screen_idx on public.jobs(held_screen_id) where held_screen_id is not null;

create function public.screen_holds() returns table(item_id uuid, held integer)
language sql volatile security invoker set search_path = '' as $$
  select held_screen_id, count(*)::int from public.jobs
  where held_screen_id is not null and (
    (status = 'AWAITING_DEVICE' and created_at > now() - interval '72 hours')
    or status in ('RECEIVED','IN_REPAIR','DIAGNOSTIC','PARTS_ARRIVED','PARTS_ORDERED')
  ) group by held_screen_id
$$;
revoke all on function public.screen_holds() from public, anon, authenticated;
grant execute on function public.screen_holds() to service_role;

-- Serialize concurrent bookings for the same physical SKU before sending confirmation.
create function public.guard_screen_hold() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare shelf integer;
begin
  select quantity into shelf from public.stock_items
    where id = new.held_screen_id and category = 'screen' for update;
  if coalesce(shelf,0) <= coalesce((select held from public.screen_holds() where item_id = new.held_screen_id),0) then
    raise exception 'Screen no longer available' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.guard_screen_hold() from public, anon, authenticated;
create trigger guard_screen_hold before insert on public.jobs
  for each row when (new.held_screen_id is not null) execute function public.guard_screen_hold();
