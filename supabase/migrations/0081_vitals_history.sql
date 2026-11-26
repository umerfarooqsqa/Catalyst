-- =====================================================================
-- 0081: Android vitals history for the Crashlytics section (2026-11-26, decided with the user)
--
-- The user: "create separate projects for crashlytics combining firebase and google". The
-- Crashlytics section (/crashlytics) shows, per app, Google Play's crash and ANR rates over time
-- next to the Firebase Crashlytics cards. Until now the vitals check (lib/monitor/run.ts) read
-- only the latest day and kept a card only when a rate was over Google's limit, so there was no
-- history to draw.
--
-- One row per app, day and metric: the user-perceived crash / ANR rate (28-day, user-weighted,
-- the metric Google's bad-behaviour thresholds use) and how many users it covers. The vitals
-- check writes the last 30 days on every run (upsert, so a day Google revises is corrected).
-- Read like the crash cards (0056): not developers, and only projects the viewer can see.
-- Written only by the service role (the Worker), like every app-monitor table.
-- =====================================================================

create table if not exists public.app_vitals_history (
  project_id  uuid not null references public.projects(id) on delete cascade,
  day         date not null,
  metric      text not null check (metric in ('crash_rate', 'anr_rate')),
  rate        numeric not null,
  users       integer,
  updated_at  timestamptz not null default now(),
  primary key (project_id, metric, day)
);

alter table public.app_vitals_history enable row level security;

drop policy if exists app_vitals_history_select on public.app_vitals_history;
create policy app_vitals_history_select on public.app_vitals_history
  for select to authenticated
  using (not public.is_contributor() and public.can_see_project(project_id));

revoke all on public.app_vitals_history from anon;
grant select on public.app_vitals_history to authenticated;

-- Bug counts per app, status and source for the Automation Testing / Manual Testing front pages
-- (one row per group instead of every bug, which also stays under the API's 1,000-row cap).
-- SECURITY INVOKER: bugs' own RLS decides what is counted, exactly as the pages would see.
create or replace function public.bug_section_counts(p_sources text[])
returns table (project_id uuid, status text, n bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select b.project_id, b.status::text, count(*)
    from public.bugs b
   where b.source = any (p_sources)
   group by b.project_id, b.status
$$;
revoke all on function public.bug_section_counts(text[]) from public, anon;
grant execute on function public.bug_section_counts(text[]) to authenticated;
