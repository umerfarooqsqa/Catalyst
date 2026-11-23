-- =====================================================================
-- 0076: Crashlytics bugs are logged at the time Crashlytics recorded them (2026-11-23, asked by
-- the user: "log the firebase crashlytics according to the date and time it was posted on
-- firebase crashlytics")
--
-- Until now a Crashlytics card and its bug carried the time catalyst found them: the first check
-- (2026-11-19) filed 115 at the same minute. The Worker now reads each card's issue for
-- Crashlytics' own firstSeenTime / lastSeenTime (lib/monitor/crashlytics.ts) and stores them as
-- app_warnings.data.crashlytics_first_seen / crashlytics_last_seen. This migration:
--   1. app_warning_file_bug: a bug filed from a Crashlytics card gets created_at (its "Logged"
--      time) = crashlytics_first_seen, and its description says when it was posted on
--      Crashlytics. Without a time yet it is logged now, as before.
--   2. trg_app_warnings_crashlytics_time: when a card's crashlytics_first_seen arrives or changes
--      (cards found before this change, or read on a later check), the bug filed from it is
--      re-dated. Only the bug catalyst filed itself (automation_key app_warning:<id>).
-- Nothing else reads bugs.created_at for logic: the SLA deadline uses now() at insert (0003),
-- emails and the bell are fired by the insert, and team activity reads audit_log.
-- =====================================================================

-- the time in a card's data, or null when missing or unreadable
create or replace function public.app_warning_posted_at(p_data jsonb)
returns timestamptz
language plpgsql stable
set search_path = public
as $$
begin
  return nullif(p_data ->> 'crashlytics_first_seen', '')::timestamptz;
exception when others then
  return null;
end;
$$;
revoke all on function public.app_warning_posted_at(jsonb) from public, anon;
grant execute on function public.app_warning_posted_at(jsonb) to authenticated, service_role;

-- 1. Filing: 0073's function, with the posted time ------------------------------------------
create or replace function public.app_warning_file_bug(p_id uuid, p_again boolean default false)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  w public.app_warnings;
  v_release uuid;
  v_bug uuid;
  v_posted timestamptz;
  v_app text := rtrim(public.email_config('email_app_url', 'https://catalyst.umerfarooqsqa.workers.dev'), '/');
begin
  select * into w from public.app_warnings where id = p_id for update;
  if not found then return null; end if;

  if w.bug_id is not null then
    if p_again then
      update public.bugs set status = 'reopened'
       where id = w.bug_id and status in ('fixed', 'ready_for_retest', 'closed');
    end if;
    return w.bug_id;
  end if;
  -- filed before and deleted by a person: only a comeback files it again
  if w.bug_filed_at is not null and not p_again then return null; end if;

  select rl.id into v_release from public.releases rl
   where rl.project_id = w.project_id and rl.version = w.data ->> 'version' limit 1;
  if v_release is null then
    select rl.id into v_release from public.releases rl join public.projects p on p.id = rl.project_id
     where rl.project_id = w.project_id and rl.version = p.current_version limit 1;
  end if;

  v_posted := case when w.source = 'crashlytics' then public.app_warning_posted_at(w.data) end;

  insert into public.bugs (project_id, title, description, severity, priority, status,
                           source, automation_key, release_id, created_by, area, created_at)
  values (w.project_id, w.title,
          concat_ws(E'\n\n',
            nullif(trim(coalesce(w.detail, '')), ''),
            'Found by catalyst''s app monitor (' || case w.source
                when 'target_api' then 'target API check'
                when 'releases' then 'Google Play releases'
                when 'play_email' then 'Play Console email'
                when 'vitals' then 'Android vitals'
                when 'crashlytics' then 'Firebase Crashlytics'
                else w.source end
              || ') on ' || to_char(w.first_seen_at at time zone 'Asia/Karachi', 'DD Mon YYYY') || '.'
              || case when v_posted is not null
                      then ' Logged at the time it was posted on Firebase Crashlytics: '
                           || to_char(v_posted at time zone 'Asia/Karachi', 'DD Mon YYYY HH24:MI') || ' PKT.'
                      else '' end,
            case when w.action_url like 'http%' then 'Where to fix it: ' || w.action_url end,
            'App warning card: ' || v_app || '/my-queue#w-' || w.id),
          'critical', 'high', 'open',
          'app_monitor', 'app_warning:' || w.id, v_release, null,
          (select key from public.role_categories where key = 'app_health'),
          coalesce(v_posted, now()))
  on conflict (project_id, automation_key) where automation_key is not null do nothing
  returning id into v_bug;
  if v_bug is null then
    -- the key is taken: a bug filed for this warning before (kept, so not deleted)
    select id into v_bug from public.bugs
     where project_id = w.project_id and automation_key = 'app_warning:' || w.id;
    if p_again then
      update public.bugs set status = 'reopened'
       where id = v_bug and status in ('fixed', 'ready_for_retest', 'closed');
    end if;
  end if;

  update public.app_warnings set bug_id = v_bug, bug_filed_at = coalesce(bug_filed_at, now()) where id = w.id;
  return v_bug;
end;
$$;
revoke all on function public.app_warning_file_bug(uuid, boolean) from public, anon, authenticated;
grant execute on function public.app_warning_file_bug(uuid, boolean) to service_role;

-- 2. Re-dating a bug when its card's posted time arrives -------------------------------------
create or replace function public.app_warnings_crashlytics_time_trg()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_posted timestamptz := public.app_warning_posted_at(new.data);
begin
  if new.source = 'crashlytics' and new.bug_id is not null and v_posted is not null
     and v_posted is distinct from public.app_warning_posted_at(old.data) then
    update public.bugs set created_at = v_posted
     where id = new.bug_id and automation_key = 'app_warning:' || new.id
       and created_at is distinct from v_posted;
  end if;
  return null;
end;
$$;
revoke all on function public.app_warnings_crashlytics_time_trg() from public, anon, authenticated;

drop trigger if exists trg_app_warnings_crashlytics_time on public.app_warnings;
create trigger trg_app_warnings_crashlytics_time
  after update of data, bug_id on public.app_warnings
  for each row execute function public.app_warnings_crashlytics_time_trg();
