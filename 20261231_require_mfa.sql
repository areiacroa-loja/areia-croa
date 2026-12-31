-- Run together with the MFA frontend and authenticated Edge Function guards.
-- Additive restrictions preserve all existing owner policies and service access.
begin;
do $$
declare target record;
begin
 for target in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p') loop
  execute format('alter table public.%I enable row level security',target.relname);
  execute format('drop policy if exists erp_require_mfa on public.%I',target.relname);
  execute format('create policy erp_require_mfa on public.%I as restrictive for all to public using ((select auth.jwt()->>''aal'')=''aal2'') with check ((select auth.jwt()->>''aal'')=''aal2'')',target.relname);
 end loop;
 for target in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='v' loop
  execute format('alter view public.%I set (security_invoker=true)',target.relname);
 end loop;
end $$;
commit;
