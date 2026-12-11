-- Going live with lemlist: launch bookkeeping, holiday pauses, the launch switch and the webhook secret.

-- Launch progress on a campaign. launch_stage: setup → leads → waiting_start → done.
alter table public.campaigns
  add column if not exists launch_stage text,
  add column if not exists launch_error text,
  add column if not exists paused_reason text,          -- 'holiday' when the portal paused it for a public holiday
  add column if not exists launched_by uuid references public.profiles(id);

alter table public.leads add column if not exists lemlist_error text;

-- Launch is switched on for Super Admins straight away; this opens it to everyone else.
alter table public.settings add column if not exists launch_enabled boolean not null default false;

-- Only a Super Admin may switch launching on or off for everyone.
create or replace function private.guard_launch_enabled() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.launch_enabled is distinct from old.launch_enabled and coalesce(auth.role(), '') = 'authenticated' and not public.is_fin_link() then
    raise exception 'Only a Super Admin can switch launching on or off.';
  end if;
  return new;
end $$;
drop trigger if exists guard_launch_enabled on public.settings;
create trigger guard_launch_enabled before update on public.settings for each row execute function private.guard_launch_enabled();
grant update (launch_enabled) on public.settings to authenticated;

-- Can the signed-in user launch campaigns right now?
create or replace function public.can_launch() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_fin_link() or coalesce((select launch_enabled from public.settings where id = 1), false);
$$;
grant execute on function public.can_launch() to authenticated;

-- The webhook secret lemlist echoes back in each event. Checked by the lemlist-webhook function (service role only).
insert into private.app_config (key, value)
values ('lemlist_hook_secret', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (key) do nothing;

create or replace function public.check_hook_secret(k text) returns boolean
language sql stable security definer set search_path = public, private as $$
  select exists (select 1 from private.app_config where key = 'lemlist_hook_secret' and value = k);
$$;
revoke execute on function public.check_hook_secret(text) from public, anon, authenticated;
grant execute on function public.check_hook_secret(text) to service_role;

create or replace function public.lemlist_hook_secret() returns text
language sql stable security definer set search_path = public, private as $$
  select value from private.app_config where key = 'lemlist_hook_secret';
$$;
revoke execute on function public.lemlist_hook_secret() from public, anon, authenticated;
grant execute on function public.lemlist_hook_secret() to service_role;

-- Every minute: carry on launches (adding leads in batches), start campaigns on their start date,
-- and pause/resume around South African public holidays.
create or replace function private.run_lemlist_tick() returns bigint
language sql security definer set search_path = public, private as $$
  select net.http_post(
    url := 'https://lqaxjvhgstdborylstzu.supabase.co/functions/v1/lemlist',
    headers := jsonb_build_object('Content-Type','application/json','x-internal-key',(select value from private.app_config where key='internal_key')),
    body := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 30000)
  where exists (select 1 from public.campaigns where status = 'launching' or (status in ('running','paused') and lemlist_campaign_id is not null));
$$;
select cron.schedule('lemlist-tick', '* * * * *', $$select private.run_lemlist_tick()$$);

-- The lemlist API key can be entered in the portal (Super Admins). It is kept encrypted in Vault and never sent back
-- to the browser; only its last 4 characters are shown. The Edge Function secret LEMLIST_API_KEY is the fallback.
alter table public.lemlist_connection
  add column if not exists key_last4 text,
  add column if not exists key_set_at timestamptz,
  add column if not exists key_set_by uuid references public.profiles(id),
  add column if not exists hook_id text,
  add column if not exists hook_registered_at timestamptz;

create or replace function public.set_lemlist_api_key(p_key text, p_by uuid) returns text
language plpgsql security definer set search_path = public, vault as $$
declare sid uuid;
begin
  select id into sid from vault.secrets where name = 'lemlist_api_key';
  if sid is null then perform vault.create_secret(p_key, 'lemlist_api_key', 'lemlist API key for the Blue PROP portal');
  else perform vault.update_secret(sid, p_key); end if;
  update public.lemlist_connection set key_last4 = right(p_key, 4), key_set_at = now(), key_set_by = p_by where id = 1;
  return right(p_key, 4);
end $$;
revoke execute on function public.set_lemlist_api_key(text, uuid) from public, anon, authenticated;
grant execute on function public.set_lemlist_api_key(text, uuid) to service_role;

create or replace function public.get_lemlist_api_key() returns text
language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'lemlist_api_key' limit 1;
$$;
revoke execute on function public.get_lemlist_api_key() from public, anon, authenticated;
grant execute on function public.get_lemlist_api_key() to service_role;
