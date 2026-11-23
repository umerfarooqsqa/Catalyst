-- 0072: the Grok API (/api/grok/*, decided with the user 2026-11-19).
-- Grok files bugs straight into projects; they carry source = 'grok' so they can be told apart
-- from manual, automation, WhatsApp and app-monitor bugs. Nothing else in the schema changes:
-- Grok's Bug Library entries are tagged 'grok', its comments start with "Grok: " (no author),
-- and audit_log records every write with no actor.
alter table public.bugs drop constraint if exists bugs_source_check;
alter table public.bugs add constraint bugs_source_check
  check (source = any (array['manual', 'automation', 'whatsapp', 'app_monitor', 'grok']));
