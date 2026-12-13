-- Showcases: each client demo of the job card (a date, what was shown) and its sign-off by the client.
create table if not exists public.showcases (
  id uuid primary key default gen_random_uuid(),
  held_on date not null,
  title text not null default 'Progress showcase',
  summary text,
  client_name text not null default 'Gerrit Nel',
  client_company text not null default 'Blue Property Group',
  presenter_name text not null default 'Darren Arbuckle',
  status text not null default 'draft' check (status in ('draft', 'signed')),
  signed_at timestamptz,
  signed_by text,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.showcase_items (
  showcase_id uuid not null references public.showcases(id) on delete cascade,
  code text not null references public.plan_items(code) on update cascade on delete cascade,
  primary key (showcase_id, code)
);
alter table public.showcases enable row level security;
alter table public.showcase_items enable row level security;
create policy showcases_read on public.showcases for select to authenticated using (public.is_admin());
create policy showcases_write on public.showcases for all to authenticated using (public.is_fin_link()) with check (public.is_fin_link());
create policy showcase_items_read on public.showcase_items for select to authenticated using (public.is_admin());
create policy showcase_items_write on public.showcase_items for all to authenticated using (public.is_fin_link()) with check (public.is_fin_link());
grant select, insert, update, delete on public.showcases, public.showcase_items to authenticated;

-- Record the client's signature: the showcase becomes signed and every built item on it is signed off.
create or replace function public.sign_showcase(p_id uuid, p_signed_by text, p_signed_on date)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_fin_link() then raise exception 'Only a Super Admin can record a sign-off.'; end if;
  update public.showcases set status = 'signed', signed_by = coalesce(nullif(trim(p_signed_by), ''), client_name),
    signed_at = coalesce(p_signed_on, current_date)::timestamptz + interval '12 hours', updated_at = now()
  where id = p_id;
  update public.plan_items set status = 'signed_off'::plan_status, signed_off_at = coalesce(p_signed_on, current_date)::timestamptz + interval '12 hours', progress = 100, remaining = null
  where code in (select code from public.showcase_items where showcase_id = p_id) and status = 'built'::plan_status;
  get diagnostics n = row_count;
  insert into public.audit_log (actor_id, actor_name, type, summary, data)
  select auth.uid(), (select full_name from public.profiles where id = auth.uid()), 'plan',
    'Showcase of ' || to_char(held_on, 'DD Mon YYYY') || ' signed by ' || signed_by || '; ' || n || ' item(s) signed off', jsonb_build_object('showcase_id', p_id)
  from public.showcases where id = p_id;
  return n;
end $$;
revoke all on function public.sign_showcase(uuid, text, date) from public, anon;
grant execute on function public.sign_showcase(uuid, text, date) to authenticated;
