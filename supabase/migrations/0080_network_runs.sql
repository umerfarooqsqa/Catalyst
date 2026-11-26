-- =====================================================================
-- 0080: network-test runs from the aktrade runner (2026-11-25, asked by the user: "advance the
-- network testing process"; chosen: bad-network testing, pass/fail limits + alerts, background data
-- use, results in the Control Center and the portal).
--
-- The runner (network_test/monitor_market_depth.py) captures the phone's traffic while a suite runs
-- (market_depth: tap -> feed latency; recovery: drops, outage, airplane mode, Wi-Fi/mobile handover;
-- background: data used idle in front and in the background, trackers, new hosts), checks the
-- numbers against its limits (config/network_limits.json) and sends one row per suite:
--   POST /api/automation/network -> this row, upserted on (project, run_id)
-- A failed limit becomes an app warning (source 'network_<check id>', so the next run that passes
-- that check clears it by itself); see app/api/automation/network/route.ts.
--
-- Visibility follows the other automation tables (0034, 0036, 0039): people who can see the
-- project, except contributor-level roles (developers). All writes go through the service role.
-- =====================================================================

create table if not exists public.network_runs (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  release_id   uuid references public.releases(id) on delete set null,
  version      text,
  platform     text,
  run_id       text not null,
  suite        text not null default 'market_depth'
               check (suite in ('market_depth', 'recovery', 'background')),
  verdict      text not null default 'pass' check (verdict in ('pass', 'warn', 'fail', 'skipped')),
  test_result  text,
  ran_at       timestamptz,
  checks       jsonb not null default '[]'::jsonb,   -- [{id, label, value, limit, unit, ok, level}]
  metrics      jsonb not null default '{}'::jsonb,   -- {scenarios: [...], background: {...}}
  hosts        jsonb not null default '{}'::jsonb,   -- {attributed, classes, trackers?, new?}
  details      jsonb not null default '{}'::jsonb,   -- latency, app domain/bytes, totals, reason, gate
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (project_id, run_id)
);
create index if not exists network_runs_project_idx on public.network_runs (project_id, ran_at desc);

drop trigger if exists trg_network_runs_updated on public.network_runs;
create trigger trg_network_runs_updated before update on public.network_runs
  for each row execute procedure public.touch_updated_at();

alter table public.network_runs enable row level security;
drop policy if exists network_runs_select on public.network_runs;
create policy network_runs_select on public.network_runs
  for select to authenticated
  using (not public.is_contributor() and public.can_see_project(project_id));
