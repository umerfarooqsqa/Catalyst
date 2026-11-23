-- =====================================================================
-- 0078: Web Tradecast Bug Library (2026-11-23, asked by the user: "add a web tradecast bug
-- library too"). Follows 0077 (Web Tradecast projects); apply 0077 first.
--
-- Like the Tradecast Bug Library (0064): base_page.platform gets a fourth value,
-- 'web_tradecast', so its entries are a list of their own:
--   - /web-tradecast/library lists them; the main Bug Library shows a "Web Tradecast" tab to
--     those who can see Web Tradecast (admins, QA, cross-platform categories);
--   - they copy only into Web Tradecast projects, whose new-bug suggestions come from them;
--   - base_page_select (0034/0070) already shows a platform's entries to its own role
--     (platform = user_platform()), so the Web Tradecast team sees them and Android/iOS/Tradecast
--     developers don't. Generic Bugs (platform NULL) stay Android/iOS only.
-- Writes stay QA/admin (0006). No entries are created.
-- =====================================================================

alter table public.base_page drop constraint if exists base_page_platform_check;
alter table public.base_page add constraint base_page_platform_check
  check (platform in ('android', 'ios', 'tradecast', 'web_tradecast'));
