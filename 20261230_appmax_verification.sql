-- Backend-only evidence on the existing private event queue. No source cutover.
begin;
alter table public.commerce_events add column if not exists api_verification jsonb;
alter table public.commerce_events add column if not exists verified_at timestamptz;
alter table public.commerce_events add column if not exists verification_error text;
-- Every delivery gets a fresh check; a stale approval must not survive a failed retry.
create or replace function public.commerce_receive(p_provider text,p_event_id text,p_topic text,p_resource text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare deliveries_now integer;
begin
 if p_provider not in ('appmax','shopify') or length(p_event_id) not between 1 and 200 or length(p_topic) not between 1 and 200 then raise exception 'Invalid event'; end if;
 insert into public.commerce_events(provider,event_id,topic,resource_id,payload,first_payload)
 values(p_provider,p_event_id,p_topic,p_resource,p_payload,p_payload)
 on conflict(provider,event_id) do update set
  deliveries=commerce_events.deliveries+1,last_received_at=now(),payload=excluded.payload,
  api_verification=case when excluded.provider='appmax' then null else commerce_events.api_verification end,
  verified_at=case when excluded.provider='appmax' then null else commerce_events.verified_at end,
  verification_error=case when excluded.provider='appmax' then null else commerce_events.verification_error end
 returning deliveries into deliveries_now;
 return jsonb_build_object('received',true,'duplicate',deliveries_now>1);
end $$;
revoke all on function public.commerce_receive(text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.commerce_receive(text,text,text,text,jsonb) to service_role;
commit;
