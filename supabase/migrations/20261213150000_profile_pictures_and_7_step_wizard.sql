-- Profile pictures: a photo per person in a public "avatars" bucket (paths are <user id>/<random>.webp)
alter table public.profiles add column if not exists avatar_url text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/webp','image/jpeg','image/png'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- you manage your own picture; Main Admins and Super Admins manage anyone's
drop policy if exists avatars_insert on storage.objects;
drop policy if exists avatars_update on storage.objects;
drop policy if exists avatars_delete on storage.objects;
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

create or replace function public.set_avatar(p_user uuid, p_url text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or (p_user <> auth.uid() and not public.is_admin()) then
    raise exception 'You can only change your own profile picture.';
  end if;
  if p_url is not null and p_url !~ ('^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/avatars/' || p_user::text || '/') then
    raise exception 'That picture isn''t stored in the portal.';
  end if;
  update public.profiles set avatar_url = p_url, updated_at = now() where id = p_user;
end $$;
revoke all on function public.set_avatar(uuid, text) from public, anon;
grant execute on function public.set_avatar(uuid, text) to authenticated;

-- The campaign wizard now has 7 steps (1 For, 2 Goal, 3 Audience, 4 Leads, 5 Messages, 6 Timing, 7 Name & launch).
update public.campaigns set wizard_step = case wizard_step when 1 then 1 when 2 then 4 when 3 then 5 when 4 then 6 else 7 end;
-- load_demo_data() was updated in place to match: running/ended demo campaigns at step 7, the demo draft at step 5 (Messages).
