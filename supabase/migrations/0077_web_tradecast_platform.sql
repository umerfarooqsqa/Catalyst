-- =====================================================================
-- 0077: Web Tradecast, a separate project type (2026-11-23, asked by the user: "create a
-- separate project type in catalyst bug portal named web tradecast where i can add projects")
--
-- Built like Tradecast (0064): a fourth value of projects.platform / roles.platform,
-- 'web_tradecast', so the visibility rules of 0034/0043 (user_platform, can_see_project, ...)
-- apply unchanged:
--   - its own projects list (/web-tradecast) and sidebar section with "+ New project"; the main
--     Projects list, the Tradecast list and the Bug Library's project pickers don't show it;
--   - a role whose platform is 'web_tradecast' sees only Web Tradecast; Android, iOS and
--     Tradecast developers don't see it; admins, QA and cross-platform categories see all;
--   - its Bug Library is added by 0078 (base_page.platform), asked for right after.
-- Automation (runners, jobs, app monitor) stays Android/iOS.
-- =====================================================================

alter table public.projects drop constraint if exists projects_platform_check;
alter table public.projects add constraint projects_platform_check
  check (platform in ('android', 'ios', 'tradecast', 'web_tradecast'));

alter table public.roles drop constraint if exists roles_platform_check;
alter table public.roles add constraint roles_platform_check
  check (platform in ('android', 'ios', 'tradecast', 'web_tradecast'));

-- the Web Tradecast team's role: developers who see only Web Tradecast (admins give it on Admin -> Users)
insert into public.roles (key, label, level, assignable, is_default, sort_order, platform)
values ('web_tradecast', 'Web Tradecast', 'contributor', true, false, 61, 'web_tradecast')
on conflict (key) do nothing;
