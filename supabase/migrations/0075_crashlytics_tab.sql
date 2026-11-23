-- =====================================================================
-- 0075: Firebase Crashlytics gets its own My Queue tab (2026-11-20, asked by the user: "i still
-- cant see firebase crashlytics section in my queue")
--
-- 0073's Crashlytics crashes (kind new_crash, critical, source crashlytics) were filed under
-- "New crashes in live build" with the Android vitals ones. They now have their own category,
-- 'crashlytics' (lib/monitor/levels.ts::warningLevel is the TS twin):
--   - app_warning_category: crashlytics before new_crashes;
--   - app_warning_files_bug: the tab is still filed as bugs (as new_crashes was);
--   - "Email me" per tab: 'crashlytics' is a valid category, on by default like the other crash tabs.
-- Non-fatal Crashlytics errors stay Not critical (no bug, no email), as decided in 0073.
-- =====================================================================

create or replace function public.app_warning_category(p_kind text, p_severity text, p_source text, p_active boolean)
returns text
language sql immutable
set search_path = public
as $$
  select case
    when not p_active then 'negligible'
    when p_source like 'monitor%' and p_source not like 'monitor_stale%' then 'negligible'
    when p_kind in ('release_name', 'reporting_api_disabled') then 'negligible'
    when p_kind = 'critical_bugs_live' then 'live_bugs'
    when p_severity = 'critical' and p_kind in ('crash_rate', 'anr_rate', 'crash_rate_device', 'anr_rate_device') then 'rates'
    when p_severity = 'critical' and p_kind = 'new_crash' and p_source = 'crashlytics' then 'crashlytics'
    when p_severity = 'critical' and p_kind = 'new_crash' then 'new_crashes'
    when public.app_warning_is_critical(p_kind, p_severity) then 'critical'
    else 'not_critical'
  end;
$$;
grant execute on function public.app_warning_category(text, text, text, boolean) to authenticated, service_role;

create or replace function public.app_warning_files_bug(p_kind text, p_severity text, p_source text, p_active boolean)
returns boolean
language sql immutable
set search_path = public
as $$
  select public.app_warning_category(p_kind, p_severity, p_source, p_active) in ('critical', 'rates', 'new_crashes', 'crashlytics');
$$;
grant execute on function public.app_warning_files_bug(text, text, text, boolean) to authenticated, service_role;

alter table public.app_warning_email_prefs drop constraint if exists app_warning_email_prefs_category_check;
alter table public.app_warning_email_prefs add constraint app_warning_email_prefs_category_check
  check (category in ('critical', 'new_crashes', 'crashlytics', 'rates', 'live_bugs', 'not_critical', 'negligible'));

create or replace function public.app_warning_emails_on(p_user uuid, p_category text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select enabled from public.app_warning_email_prefs where user_id = p_user and category = p_category),
    p_category in ('critical', 'new_crashes', 'crashlytics', 'rates', 'live_bugs'));
$$;
