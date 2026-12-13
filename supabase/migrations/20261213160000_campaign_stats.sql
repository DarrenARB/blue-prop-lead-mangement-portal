-- Per-campaign numbers for the Campaigns overview. Runs as the caller (security invoker), so RLS decides which
-- campaigns, leads, conversations and hot leads each person can count.
create or replace function public.campaign_stats()
returns table (
  campaign_id uuid, total int, waiting int, sent int, delivered int, read int, replied int, failed int, stopped int,
  on_step1 int, on_step2 int, on_step3 int, hot int, opt_outs int, last_event_at timestamptz, first_reply_at timestamptz
) language sql stable security invoker set search_path = public as $$
  with l as (
    select campaign_id,
      count(*)::int total,
      count(*) filter (where state in ('ready','queued'))::int waiting,
      count(*) filter (where state in ('sent','delivered','read','replied'))::int sent,
      count(*) filter (where state in ('delivered','read','replied'))::int delivered,
      count(*) filter (where state in ('read','replied'))::int read,
      count(*) filter (where state = 'replied')::int replied,
      count(*) filter (where state = 'failed')::int failed,
      count(*) filter (where state in ('stopped','removed'))::int stopped,
      count(*) filter (where state in ('sent','delivered','read') and coalesce(current_step,1) = 1)::int on_step1,
      count(*) filter (where state in ('sent','delivered','read') and current_step = 2)::int on_step2,
      count(*) filter (where state in ('sent','delivered','read') and current_step >= 3)::int on_step3,
      max(last_event_at) last_event_at
    from leads group by campaign_id
  ), h as (
    select campaign_id, count(*)::int hot from hot_leads where active group by campaign_id
  ), cv as (
    select campaign_id, count(*) filter (where opt_out)::int opt_outs, min(created_at) first_reply_at from conversations group by campaign_id
  )
  select c.id, coalesce(l.total,0), coalesce(l.waiting,0), coalesce(l.sent,0), coalesce(l.delivered,0), coalesce(l.read,0),
    coalesce(l.replied,0), coalesce(l.failed,0), coalesce(l.stopped,0), coalesce(l.on_step1,0), coalesce(l.on_step2,0), coalesce(l.on_step3,0),
    coalesce(h.hot,0), coalesce(cv.opt_outs,0), l.last_event_at, cv.first_reply_at
  from campaigns c
  left join l on l.campaign_id = c.id
  left join h on h.campaign_id = c.id
  left join cv on cv.campaign_id = c.id
$$;
revoke all on function public.campaign_stats() from public, anon;
grant execute on function public.campaign_stats() to authenticated;
