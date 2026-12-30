-- Backend-only evidence on the existing private event queue. No source cutover.
begin;
alter table public.commerce_events add column if not exists api_verification jsonb;
alter table public.commerce_events add column if not exists verified_at timestamptz;
commit;
