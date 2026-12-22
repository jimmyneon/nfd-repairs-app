create or replace function public.hdmi_mark_dispatched(p_booking uuid, p_carrier text, p_tracking text, p_url text)
returns void language plpgsql set search_path to 'public','pg_temp' as $$
declare b hdmi_bookings%rowtype;
begin
 select * into b from hdmi_bookings where id=p_booking for update;
 if not found or b.testing_completed_at is null or b.paid_pence<b.total_pence or b.cancelled_at is not null then raise exception 'Not ready for dispatch'; end if;
 if length(p_carrier)<2 or length(p_tracking)<5 or p_url not like 'https://%' then raise exception 'Carrier tracking required'; end if;
 if b.dispatched_at is not null then return; end if;
 -- Manual Post Office labels must enter the same tracking poll as purchased courier labels.
 insert into hdmi_shipments(booking_id,direction,idempotency_key,courier,service_name,status,tracking_number,tracking_url)
 values (b.id,'return','return:'||b.id::text,case when p_tracking ~* '^[A-Z]{2}[0-9]{9}GB$' or p_carrier ilike '%royal mail%' then 'royalmail' when p_carrier ilike '%dpd%' then 'dpd' else 'manual' end,p_carrier,'booked',p_tracking,p_url)
 on conflict (booking_id,direction) do nothing;
 if not exists(select 1 from hdmi_shipments where booking_id=b.id and direction='return' and tracking_number=p_tracking) then
   raise exception 'Check the existing return shipment before recording dispatch';
 end if;
 update hdmi_bookings set dispatched_at=now(),carrier=p_carrier,carrier_tracking=p_tracking,carrier_url=p_url where id=b.id;
 update jobs set status='COMPLETED' where id=b.job_id;
 insert into hdmi_outbox(booking_id,kind,key,payload) values(b.id,'update','dispatched:'||b.id::text,jsonb_build_object('label','Your repaired console is on its way back to you — you can follow it with the tracking below.','carrier',p_carrier,'tracking',p_tracking,'trackingUrl',p_url)) on conflict do nothing;
end $$;