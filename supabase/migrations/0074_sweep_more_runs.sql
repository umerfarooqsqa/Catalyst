-- =====================================================================
-- 0074: the sweep starts up to 16 Worker runs per 5 minutes (was 8) (2026-11-19)
--
-- Found on the first Crashlytics day: one run does one check, so 8 runs per sweep = 96 checks an
-- hour, while Play (60 apps hourly) + vitals (60 every 6 h) + Crashlytics (21 hourly, 0073) need
-- ~91 an hour plus key listings and adoptions. A backlog of 80 checks had built up. 16 runs per
-- sweep (~4,600 Worker requests a day, well inside the Free plan's 100,000) keeps up with room.
-- Same function as 0073 otherwise.
-- =====================================================================

create or replace function public.app_monitor_sweep()
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  cfg public.app_monitor_config;
  r record;
  v_items jsonb;
  v_due int;
  v_unadopted int;
  v_keys int;
begin
  select * into cfg from public.app_monitor_config;
  if not cfg.enabled then
    return;
  end if;
  for r in
    select c.project_id, c."check", c.last_ok_at, c.last_error, c.created_at
      from public.app_monitor_checks c
  loop
    -- stale = no success for the check's own interval plus stale_minutes (0061)
    if coalesce(r.last_ok_at, r.created_at) < now() - make_interval(mins => cfg.stale_minutes) - public.monitor_every(r."check") then
      v_items := jsonb_build_array(jsonb_build_object(
        'kind', 'monitor_stale', 'severity', 'critical', 'fingerprint', 'monitor_stale:' || r."check",
        'title', case r."check" when 'vitals' then 'Android vitals checks have stopped'
                                when 'crashlytics' then 'Crashlytics checks have stopped'
                                else 'Google Play checks have stopped' end,
        'detail', 'The last successful check was '
                  || coalesce(to_char(r.last_ok_at at time zone 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') || ' (PKT)', 'never')
                  || coalesce('. Last error: ' || r.last_error, '.')
                  || ' Until it runs again, new warnings for this app are not detected.',
        'action_url', '/admin/google-play'));
    else
      v_items := '[]'::jsonb;
    end if;
    perform public.app_warnings_sync(r.project_id, 'monitor_stale_' || r."check", v_items);
  end loop;
  select count(*) into v_due from public.app_monitor_checks
   where next_due_at <= now() and claimed_at is null;
  select count(distinct package) into v_unadopted from public.play_key_apps b
   where not exists (select 1 from public.projects p where p.android_package = b.package)
     and not exists (select 1 from public.play_apps_ignored i where i.package = b.package)
     and (b.adopt_tried_at is null or b.adopt_tried_at < now() - interval '1 hour');
  select (select count(*) from public.play_keys
           where apps_checked_at is null or apps_checked_at < now() - interval '1 day')
       + (select count(*) from public.crashlytics_keys
           where apps_checked_at is null or apps_checked_at < now() - interval '1 day')
    into v_keys;
  for i in 1 .. least(v_due + v_unadopted + least(v_keys, 1), 16) loop
    perform public.app_monitor_kick();
  end loop;
end;
$$;
revoke all on function public.app_monitor_sweep() from public, anon, authenticated;
