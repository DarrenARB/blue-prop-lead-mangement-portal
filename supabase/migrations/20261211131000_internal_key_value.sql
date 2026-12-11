create or replace function public.internal_key_value() returns text
language sql stable security definer set search_path = public, private as $$
  select value from private.app_config where key = 'internal_key';
$$;
revoke execute on function public.internal_key_value() from public, anon, authenticated;
grant execute on function public.internal_key_value() to service_role;
