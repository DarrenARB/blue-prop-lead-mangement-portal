-- Tick items off live during the showcase: only ticked items go on the sign-off PDF as "shown and completed".
alter table public.showcase_items add column if not exists shown boolean not null default false;
alter table public.showcase_items add column if not exists shown_at timestamptz;
alter table public.showcase_items add column if not exists sort int;
-- sign_showcase() now refuses when nothing is ticked and signs off only ticked (shown) built items.
create or replace function public.sign_showcase(p_id uuid, p_signed_by text, p_signed_on date)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_fin_link() then raise exception 'Only a Super Admin can record a sign-off.'; end if;
  if not exists (select 1 from public.showcase_items where showcase_id = p_id and shown) then
    raise exception 'Tick at least one item as shown before recording the signature.';
  end if;
  update public.showcases set status = 'signed', signed_by = coalesce(nullif(trim(p_signed_by), ''), client_name),
    signed_at = coalesce(p_signed_on, current_date)::timestamptz + interval '12 hours', updated_at = now()
  where id = p_id;
  update public.plan_items set status = 'signed_off'::plan_status, signed_off_at = coalesce(p_signed_on, current_date)::timestamptz + interval '12 hours', progress = 100, remaining = null
  where code in (select code from public.showcase_items where showcase_id = p_id and shown) and status = 'built'::plan_status;
  get diagnostics n = row_count;
  insert into public.audit_log (actor_id, actor_name, type, summary, data)
  select auth.uid(), (select full_name from public.profiles where id = auth.uid()), 'plan',
    'Showcase of ' || to_char(held_on, 'DD Mon YYYY') || ' signed by ' || signed_by || '; ' || n || ' item(s) signed off', jsonb_build_object('showcase_id', p_id)
  from public.showcases where id = p_id;
  return n;
end $$;
