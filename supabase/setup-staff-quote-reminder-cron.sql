-- Activate only after the reminder API deployment is live.
create or replace function public.dispatch_staff_quote_reminders(p_dry_run boolean default false)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_secret text; v_response extensions.http_response; v_result jsonb;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name='nfdr_invoice_cron_secret' limit 1;
  if v_secret is null then raise exception 'Staff reminder scheduler credential is missing'; end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT','55');
  perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT','10');
  select * into v_response from extensions.http(('GET',
    'https://nfd-repairs-app.vercel.app/api/enquiries/staff-reminders'||case when p_dry_run then '?dry_run=1' else '' end,
    array[extensions.http_header('Authorization','Bearer '||v_secret)],'application/json','')::extensions.http_request);
  if v_response.status<>200 then raise exception 'Staff reminder runner returned HTTP %',v_response.status; end if;
  v_result:=v_response.content::jsonb;
  if v_result->>'success' is distinct from 'true' then raise exception 'Staff reminder runner failed'; end if;
  return v_result;
end $$;
revoke all on function public.dispatch_staff_quote_reminders(boolean) from public,anon,authenticated,service_role;
select cron.schedule('staff-quote-action-reminders','* * * * *','select public.dispatch_staff_quote_reminders();');
