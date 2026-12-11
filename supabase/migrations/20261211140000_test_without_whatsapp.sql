-- Super-Admin switch for testing lemlist without WhatsApp (e.g. a lemlist trial with no WhatsApp add-on):
-- campaigns can be made for agents without a number and "test launched": created in lemlist with leads and schedule,
-- no WhatsApp steps or sender, never started.
alter table public.settings add column if not exists test_without_whatsapp boolean not null default false;
alter table public.campaigns add column if not exists is_test boolean not null default false;
grant update (test_without_whatsapp) on public.settings to authenticated;

create or replace function private.guard_launch_enabled() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.launch_enabled is distinct from old.launch_enabled or new.test_without_whatsapp is distinct from old.test_without_whatsapp)
     and coalesce(auth.role(), '') = 'authenticated' and not public.is_fin_link() then
    raise exception 'Only a Super Admin can change the launch switches.';
  end if;
  return new;
end $$;
