-- =====================================================================
-- 0082: the crash / ANR rate history is readable by App health members too (2026-11-26)
--
-- Found while testing the Crashlytics section (0081): crash cards are readable by developers in
-- the App health role category (0058: (not is_contributor() or in_app_health())), the people
-- who handle crashes, but 0081 gave app_vitals_history 0056's older rule (not is_contributor()),
-- so they saw the cards without the rate trend. Same rule as app_warnings_select now.
-- =====================================================================
drop policy if exists app_vitals_history_select on public.app_vitals_history;
create policy app_vitals_history_select on public.app_vitals_history
  for select to authenticated
  using ((not public.is_contributor() or public.in_app_health()) and public.can_see_project(project_id));
