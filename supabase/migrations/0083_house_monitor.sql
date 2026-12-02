-- =====================================================================
-- 0083: House Monitor (2026-12-02, decided with the user)
--
-- The user asked to monitor every Kinetic failure point that can be watched on a running client
-- house ("firewall, disconnections on clients machine and all failure points that needs constant
-- monitoring just like crashlytics does") and report them to catalyst. Decided:
--   - each house runs an agent (kinetic-mainserver ops/monitor/House-Monitor.ps1) that pushes over
--     HTTPS straight to catalyst with its own send-only key (POST /api/automation/house);
--   - the agent reports facts (signals); the rules that turn them into failure points live HERE
--     (house_rules, loaded from cats-infra reference/failure-points.json by fp_catalog_load), so they
--     change without redeploying any house and the Worker stays under the free plan's 10 ms CPU;
--   - cards go through app_warnings like Crashlytics (source 'house:<id>', ':silent', ':deploy');
--     S1 and S2 ring the bell and email ALL QA/admins (not App health); S1 files a bug in the Kinetic
--     MainServer project with the Failure points page's key fp:<id>|<version>|<house>, so the page,
--     the QA Console and the monitor never file the same thing twice.
-- Tables: fp_catalog, house_rules, house_monitor_config, houses, house_samples (48 h),
-- house_history (hourly, 90 days). Sweep: pg_cron catalyst-house-monitor every 2 minutes.
-- Tests: supabase/tests/0083_house_monitor.test.mjs (PGlite).
-- =====================================================================

-- 1. The failure-point catalog and its monitor rules --------------------------------------------
create table if not exists public.fp_catalog (
  id        text primary key check (id ~ '^FP-(MS|DP|QC)-[A-Z]?[0-9]+$'),
  area      text not null,
  severity  text not null check (severity in ('S1', 'S2', 'S3', 'S4')),
  category  text not null,
  title     text not null,
  recovery  text,
  fix       text,
  bug_area  text            -- role category key the bug is filed under (only if it exists)
);

create table if not exists public.house_rules (
  rule_key      text primary key,                       -- '<fp id>#<n>'
  fp_id         text not null references public.fp_catalog(id) on delete cascade,
  severity      text check (severity in ('S1', 'S2', 'S3', 'S4')),   -- null = the entry's
  signal        text not null,                          -- a monitorSignals key, or 'log'
  op            text not null check (op in ('eq', 'ne', 'gte', 'lte')),
  value         jsonb not null,
  for_samples   int not null default 1 check (for_samples >= 1),
  market_hours  text not null default 'any' check (market_hours in ('any', 'only', 'outside')),
  hold_minutes  int check (hold_minutes is null or hold_minutes > 0),
  patterns      text[]                                  -- log rules: regexes the agent counts
);

create table if not exists public.house_monitor_config (
  id             boolean primary key default true check (id),
  enabled        boolean not null default true,
  silent_minutes int not null default 6 check (silent_minutes >= 2),
  -- PSX trading hours: NOT VERIFIED against the exchange calendar; QA/admin adjust them here
  market_tz      text not null default 'Asia/Karachi',
  market_days    int[] not null default '{1,2,3,4,5}',  -- ISO day of week, Monday = 1
  market_open    time not null default '09:00',
  market_close   time not null default '16:00',
  rules_version  text
);
insert into public.house_monitor_config (id) values (true) on conflict (id) do nothing;

-- 2. Houses and what they report ------------------------------------------------------------------
create table if not exists public.houses (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null check (char_length(trim(name)) between 1 and 80),
  project_id         uuid not null references public.projects(id) on delete cascade,
  key_hash           text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),   -- sha256 of the key
  key_prefix         text not null,                     -- first characters, to recognise it
  expected_user      text,
  created_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  revoked_at         timestamptz,
  last_seen_at       timestamptz,                       -- last push received
  last_sample_at     timestamptz,                       -- newest sample time (house clock)
  last_state         jsonb not null default '{}'::jsonb,   -- newest signals
  rule_state         jsonb not null default '{}'::jsonb,   -- per rule: n, last_true, firing
  agent_version      text,
  mainserver_version text,
  host               text,
  clock_offset_ms    int,
  dropped_samples    int not null default 0,
  silent_since       timestamptz
);
create unique index if not exists houses_name_key on public.houses (lower(trim(name)));

create table if not exists public.house_samples (
  house_id     uuid not null references public.houses(id) on delete cascade,
  taken_at     timestamptz not null,
  received_at  timestamptz not null default now(),
  signals      jsonb not null,
  primary key (house_id, taken_at)
);

create table if not exists public.house_history (
  house_id      uuid not null references public.houses(id) on delete cascade,
  hour          timestamptz not null,
  samples       int not null,
  running_pct   numeric,
  fix_up_pct    numeric,
  db_link_pct   numeric,
  branches_min  numeric,
  branches_avg  numeric,
  disk_min_pct  numeric,
  offset_max_ms numeric,
  primary key (house_id, hour)
);

-- 3. Who reads what --------------------------------------------------------------------------------
-- Everyone not bound to one platform (admins, QA, cross-platform categories): the people who see the
-- no-platform Kinetic MainServer project. Nobody writes directly: the functions below do.
alter table public.fp_catalog enable row level security;
alter table public.house_rules enable row level security;
alter table public.house_monitor_config enable row level security;
alter table public.houses enable row level security;
alter table public.house_samples enable row level security;
alter table public.house_history enable row level security;

drop policy if exists fp_catalog_select on public.fp_catalog;
create policy fp_catalog_select on public.fp_catalog for select to authenticated using (true);
drop policy if exists house_rules_select on public.house_rules;
create policy house_rules_select on public.house_rules for select to authenticated using (public.user_platform() is null);
drop policy if exists house_monitor_config_select on public.house_monitor_config;
create policy house_monitor_config_select on public.house_monitor_config for select to authenticated using (public.user_platform() is null);
drop policy if exists houses_select on public.houses;
create policy houses_select on public.houses for select to authenticated using (public.user_platform() is null);
drop policy if exists house_samples_select on public.house_samples;
create policy house_samples_select on public.house_samples for select to authenticated using (public.user_platform() is null);
drop policy if exists house_history_select on public.house_history;
create policy house_history_select on public.house_history for select to authenticated using (public.user_platform() is null);

revoke all on public.fp_catalog, public.house_rules, public.house_monitor_config, public.houses,
              public.house_samples, public.house_history from anon, authenticated;
grant select on public.fp_catalog, public.house_rules, public.house_monitor_config,
                public.house_samples, public.house_history to authenticated;
-- never the key hash
grant select (id, name, project_id, key_prefix, expected_user, created_by, created_at, revoked_at,
              last_seen_at, last_sample_at, last_state, agent_version, mainserver_version, host,
              clock_offset_ms, dropped_samples, silent_since) on public.houses to authenticated;
grant all on public.fp_catalog, public.house_rules, public.house_monitor_config, public.houses,
             public.house_samples, public.house_history to service_role;

-- 4. Loading the catalog (the seed file written by catalyst scripts/sync-failure-points.mjs) -------
create or replace function public.fp_catalog_load(p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  e jsonb; r jsonb; i int; v_rules int := 0;
begin
  for e in select * from jsonb_array_elements(p -> 'entries') loop
    insert into public.fp_catalog (id, area, severity, category, title, recovery, fix, bug_area)
    values (e ->> 'id', e ->> 'area', e ->> 'severity', e ->> 'category', e ->> 'title', e ->> 'recovery', e ->> 'fix',
            case when e ->> 'category' in ('network-firewall', 'windows-host', 'deploy', 'ci-release') then 'devops'
                 when e ->> 'category' in ('database', 'msmq') then 'database'
                 when e ->> 'category' = 'fix-session' then 'backend' end)
    on conflict (id) do update set area = excluded.area, severity = excluded.severity, category = excluded.category,
      title = excluded.title, recovery = excluded.recovery, fix = excluded.fix, bug_area = excluded.bug_area;
  end loop;
  delete from public.house_rules;
  for e in select * from jsonb_array_elements(p -> 'entries') loop
    i := 0;
    for r in select * from jsonb_array_elements(coalesce(e -> 'monitor', '[]'::jsonb)) loop
      insert into public.house_rules (rule_key, fp_id, severity, signal, op, value, for_samples, market_hours, hold_minutes, patterns)
      values (e ->> 'id' || '#' || i, e ->> 'id', r ->> 'severity', r ->> 'signal', r ->> 'op', r -> 'value',
              coalesce((r ->> 'forSamples')::int, 1), coalesce(r ->> 'marketHours', 'any'), (r ->> 'holdMinutes')::int,
              case when r ? 'patterns' then array(select jsonb_array_elements_text(r -> 'patterns')) end);
      i := i + 1; v_rules := v_rules + 1;
    end loop;
  end loop;
  update public.house_monitor_config set rules_version = coalesce(p ->> 'version', p ->> 'asOf');
  return jsonb_build_object('entries', jsonb_array_length(p -> 'entries'), 'rules', v_rules, 'version', coalesce(p ->> 'version', p ->> 'asOf'));
end;
$$;
revoke all on function public.fp_catalog_load(jsonb) from public, anon, authenticated;
grant execute on function public.fp_catalog_load(jsonb) to service_role;

-- 5. Rule helpers ------------------------------------------------------------------------------------
create or replace function public.house_in_market(p_at timestamptz)
returns boolean
language sql stable
set search_path = public
as $$
  select coalesce((select extract(isodow from (p_at at time zone c.market_tz))::int = any (c.market_days)
                      and (p_at at time zone c.market_tz)::time between c.market_open and c.market_close
                     from public.house_monitor_config c), false);
$$;

-- null = the signal was not collected: the rule keeps its state (unknown is never "healthy")
create or replace function public.house_rule_matches(v jsonb, p_op text, p_value jsonb)
returns boolean
language sql immutable
as $$
  select case
    when v is null or jsonb_typeof(v) = 'null' then null
    when p_op = 'eq' then v = p_value
    when p_op = 'ne' then v <> p_value
    when jsonb_typeof(v) <> 'number' or jsonb_typeof(p_value) <> 'number' then null
    when p_op = 'gte' then (v #>> '{}')::numeric >= (p_value #>> '{}')::numeric
    when p_op = 'lte' then (v #>> '{}')::numeric <= (p_value #>> '{}')::numeric
  end;
$$;

create or replace function public.house_num(v jsonb)
returns numeric
language sql immutable
as $$ select case when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric end $$;

-- 6. Ingest: one call per push (service role, from POST /api/automation/house) ---------------------
create or replace function public.house_ingest(p_key_hash text, p_samples jsonb, p_meta jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  h public.houses;
  s jsonb; r public.house_rules; inc jsonb; fp public.fp_catalog;
  v_taken timestamptz; v_sig jsonb; v_state jsonb; st jsonb; v jsonb;
  m boolean; n int; lt timestamptz; firing boolean; v_market boolean;
  v_accepted int := 0; v_newest timestamptz; v_newest_sig jsonb; v_rows int;
  v_items jsonb; v_inc_items jsonb := '[]'::jsonb; v_id text;
begin
  select * into h from public.houses where key_hash = p_key_hash and revoked_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown_key'); end if;
  v_state := h.rule_state;
  v_newest := h.last_sample_at;

  for s in
    select x from jsonb_array_elements(coalesce(p_samples, '[]'::jsonb)) x
     order by (x ->> 'taken_at') limit 120
  loop
    begin
      v_taken := (s ->> 'taken_at')::timestamptz;
    exception when others then continue;
    end;
    if v_taken is null or v_taken > now() + interval '10 minutes' or v_taken < now() - interval '8 days' then continue; end if;
    v_sig := case when jsonb_typeof(s -> 'signals') = 'object' then s -> 'signals' else '{}'::jsonb end;
    insert into public.house_samples (house_id, taken_at, signals) values (h.id, v_taken, v_sig)
    on conflict (house_id, taken_at) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then continue; end if;             -- sent twice: already counted
    v_accepted := v_accepted + 1;
    if v_newest is null or v_taken >= v_newest then v_newest := v_taken; v_newest_sig := v_sig; end if;
    v_market := public.house_in_market(v_taken);

    for r in select * from public.house_rules order by rule_key loop
      st := coalesce(v_state -> r.rule_key, '{}'::jsonb);
      v := case when r.signal = 'log' then v_sig -> ('log.' || r.fp_id) else v_sig -> r.signal end;
      if r.signal like 'house.%' then continue; end if;   -- worked out here, not sent (the sweep)
      m := public.house_rule_matches(v, r.op, r.value);
      if m is not null and ((r.market_hours = 'only' and not v_market) or (r.market_hours = 'outside' and v_market)) then
        m := false;
      end if;
      -- not collected (m is null): the count stands, only a hold window can run out
      n := case when m then coalesce((st ->> 'n')::int, 0) + 1 when not m then 0 else coalesce((st ->> 'n')::int, 0) end;
      lt := case when m then v_taken else (st ->> 'last_true')::timestamptz end;
      firing := n >= r.for_samples
                or (r.hold_minutes is not null and lt is not null and lt > v_taken - make_interval(mins => r.hold_minutes));
      v_state := v_state || jsonb_build_object(r.rule_key,
                   jsonb_build_object('n', n, 'last_true', lt, 'firing', firing,
                                      'value', case when m is null then st -> 'value' else v end, 'at', v_taken));
    end loop;
  end loop;

  update public.houses
     set last_seen_at = now(),
         last_sample_at = v_newest,
         last_state = coalesce(v_newest_sig, last_state),
         rule_state = v_state,
         agent_version = coalesce(nullif(p_meta ->> 'agent_version', ''), agent_version),
         mainserver_version = coalesce(nullif(p_meta ->> 'mainserver_version', ''), mainserver_version),
         host = coalesce(nullif(p_meta ->> 'host', ''), host),
         clock_offset_ms = coalesce(public.house_num(p_meta -> 'clock_offset_ms')::int, clock_offset_ms),
         dropped_samples = coalesce(public.house_num(p_meta -> 'dropped')::int, dropped_samples),
         silent_since = null
   where id = h.id
  returning * into h;

  -- one card per failure point that fires, at the worst severity among its firing rules
  select coalesce(jsonb_agg(jsonb_build_object(
           'fingerprint', 'fp:' || x.fp_id || ':' || h.id,
           'kind', 'house_' || lower(x.sev),
           'severity', case when x.sev = 'S1' then 'critical' else 'warning' end,
           'title', h.name || ': ' || x.title,
           'detail', x.why || E'\n\nRecovery: ' || coalesce(x.recovery, '-'),
           'action_url', '/house-health/' || h.id,
           'data', jsonb_build_object('fp_id', x.fp_id, 'fp_severity', x.sev, 'house', h.name, 'house_id', h.id,
                                      'version', h.mainserver_version, 'host', h.host, 'signals', x.vals))), '[]'::jsonb)
    into v_items
    from (select fc.id as fp_id, fc.title, fc.recovery,
                 min(coalesce(hr.severity, fc.severity)) as sev,
                 string_agg(case when hr.signal = 'log' then 'ErrorLogs: ' || array_to_string(hr.patterns, ' / ')
                                 else hr.signal || ' ' || hr.op || ' ' || (hr.value #>> '{}') end
                            || coalesce(' (now ' || (v_state -> hr.rule_key -> 'value' #>> '{}') || ')', ''), '; ' order by hr.rule_key) as why,
                 jsonb_object_agg(case when hr.signal = 'log' then 'log.' || hr.fp_id else hr.signal end,
                                  v_state -> hr.rule_key -> 'value') as vals
            from public.house_rules hr join public.fp_catalog fc on fc.id = hr.fp_id
           where (v_state -> hr.rule_key ->> 'firing')::boolean
           group by fc.id, fc.title, fc.recovery) x;
  perform public.app_warnings_sync(h.project_id, 'house:' || h.id, v_items, true);
  perform public.app_warnings_sync(h.project_id, 'house:' || h.id || ':silent', '[]'::jsonb, true);

  -- deploy incident files the agent found in _deploy (Deploy-MainServer.ps1 v3): one card per
  -- matched failure point; they stay until a person closes them
  for inc in select * from jsonb_array_elements(coalesce(p_meta -> 'incidents', '[]'::jsonb)) limit 20 loop
    for v_id in select jsonb_array_elements_text(coalesce(inc -> 'matched', '[]'::jsonb)) limit 5 loop
      select * into fp from public.fp_catalog where id = v_id;
      if not found then continue; end if;
      v_inc_items := v_inc_items || jsonb_build_object(
        'fingerprint', 'incident:' || left(coalesce(inc ->> 'file', '?'), 120) || ':' || fp.id,
        'kind', 'house_' || lower(fp.severity),
        'severity', case when fp.severity = 'S1' then 'critical' else 'warning' end,
        'title', h.name || ': deploy ' || coalesce(inc ->> 'action', '?') || ' ' || coalesce(lower(inc ->> 'result'), 'failed') || ': ' || fp.title,
        'detail', left(coalesce(inc ->> 'message', ''), 600) || E'\n\nRecovery: ' || coalesce(fp.recovery, '-'),
        'action_url', '/house-health/' || h.id,
        'data', jsonb_build_object('fp_id', fp.id, 'fp_severity', fp.severity, 'house', h.name, 'house_id', h.id,
                                   'version', coalesce(nullif(inc ->> 'toVersion', ''), inc ->> 'fromVersion', h.mainserver_version),
                                   'host', h.host, 'incident', inc ->> 'file', 'time', inc ->> 'time'));
    end loop;
  end loop;
  if jsonb_array_length(v_inc_items) > 0 then
    perform public.app_warnings_sync(h.project_id, 'house:' || h.id || ':deploy', v_inc_items, false);
  end if;

  return jsonb_build_object('ok', true, 'accepted', v_accepted, 'server_time', now(),
                            'rules_version', (select rules_version from public.house_monitor_config));
end;
$$;
revoke all on function public.house_ingest(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.house_ingest(text, jsonb, jsonb) to service_role;

-- 7. The sweep: silent houses, roll-ups, retention (pg_cron every 2 minutes) ----------------------
create or replace function public.house_monitor_sweep()
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  c public.house_monitor_config;
  h public.houses;
  v_sev text; v_silent int := 0; v_title text;
begin
  select * into c from public.house_monitor_config;
  if not c.enabled then return jsonb_build_object('enabled', false); end if;
  select title into v_title from public.fp_catalog where id = 'FP-MS-19';
  for h in select * from public.houses where revoked_at is null and last_seen_at is not null
                                         and last_seen_at < now() - make_interval(mins => c.silent_minutes) loop
    v_sev := case when public.house_in_market(now()) and h.last_state ->> 'fix.connected' = 'false' then 'S1'
                  when public.house_in_market(now()) then 'S2' else 'S3' end;
    update public.houses set silent_since = coalesce(silent_since, last_seen_at) where id = h.id;
    perform public.app_warnings_sync(h.project_id, 'house:' || h.id || ':silent', jsonb_build_array(jsonb_build_object(
      'fingerprint', 'fp:FP-MS-19:' || h.id,
      'kind', 'house_' || lower(v_sev),
      'severity', case when v_sev = 'S1' then 'critical' else 'warning' end,
      'title', h.name || ': not reporting since ' || to_char(h.last_seen_at at time zone c.market_tz, 'DD Mon HH24:MI') || ' PKT',
      'detail', coalesce(v_title, 'House not reporting') || '. Last push ' ||
                round(extract(epoch from now() - h.last_seen_at) / 60) || ' min ago; FIX was ' ||
                coalesce(case h.last_state ->> 'fix.connected' when 'true' then 'up' when 'false' then 'DOWN' end, 'unknown') ||
                ' at the last sample. Buffered samples fill in the gap when the house reconnects.',
      'action_url', '/house-health/' || h.id,
      'data', jsonb_build_object('fp_id', 'FP-MS-19', 'fp_severity', v_sev, 'house', h.name, 'house_id', h.id,
                                 'version', h.mainserver_version, 'host', h.host, 'last_seen', h.last_seen_at))), true);
    v_silent := v_silent + 1;
  end loop;

  insert into public.house_history (house_id, hour, samples, running_pct, fix_up_pct, db_link_pct,
                                    branches_min, branches_avg, disk_min_pct, offset_max_ms)
  select house_id, date_trunc('hour', taken_at), count(*),
         avg(case signals ->> 'process.running' when 'true' then 100 when 'false' then 0 end),
         avg(case signals ->> 'fix.connected' when 'true' then 100 when 'false' then 0 end),
         avg(case signals ->> 'db.link' when 'true' then 100 when 'false' then 0 end),
         min(public.house_num(signals -> 'branches.connected')),
         avg(public.house_num(signals -> 'branches.connected')),
         min(public.house_num(signals -> 'disk.min_free_pct')),
         max(abs(public.house_num(signals -> 'clock.offset_ms')))
    from public.house_samples
   where taken_at >= date_trunc('hour', now()) - interval '1 hour'
   group by house_id, date_trunc('hour', taken_at)
  on conflict (house_id, hour) do update set samples = excluded.samples, running_pct = excluded.running_pct,
    fix_up_pct = excluded.fix_up_pct, db_link_pct = excluded.db_link_pct, branches_min = excluded.branches_min,
    branches_avg = excluded.branches_avg, disk_min_pct = excluded.disk_min_pct, offset_max_ms = excluded.offset_max_ms;

  delete from public.house_samples where taken_at < now() - interval '48 hours';
  delete from public.house_history where hour < now() - interval '90 days';
  return jsonb_build_object('enabled', true, 'silent', v_silent);
end;
$$;
revoke all on function public.house_monitor_sweep() from public, anon, authenticated;
grant execute on function public.house_monitor_sweep() to service_role;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    if exists (select 1 from cron.job where jobname = 'catalyst-house-monitor') then
      perform cron.unschedule('catalyst-house-monitor');
    end if;
    perform cron.schedule('catalyst-house-monitor', '*/2 * * * *', 'select public.house_monitor_sweep()');
  end if;
exception when others then
  raise notice 'pg_cron scheduling skipped: %', sqlerrm;
end $$;

-- 8. Filing an S1 as a bug (the Failure points page's key) -----------------------------------------
create or replace function public.house_file_bug(p_id uuid, p_again boolean default false)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  w public.app_warnings;
  h public.houses;
  fp public.fp_catalog;
  v_version text; v_key text; v_release uuid; v_bug uuid;
  v_app text := rtrim(public.email_config('email_app_url', 'https://catalyst.umerfarooqsqa.workers.dev'), '/');
begin
  select * into w from public.app_warnings where id = p_id for update;
  if not found then return null; end if;
  if w.bug_id is not null then
    if p_again then
      update public.bugs set status = 'reopened' where id = w.bug_id and status in ('fixed', 'ready_for_retest', 'closed');
    end if;
    return w.bug_id;
  end if;
  if w.bug_filed_at is not null and not p_again then return null; end if;   -- filed, then deleted by a person

  select * into h from public.houses where id = (w.data ->> 'house_id')::uuid;
  select * into fp from public.fp_catalog where id = w.data ->> 'fp_id';
  if h.id is null or fp.id is null then return null; end if;

  -- the same normalisation as lib/failure-points.ts (normalizeVersion + dedupeKey)
  v_version := trim(coalesce(w.data ->> 'version', ''));
  v_version := case when v_version ~ '^v?[0-9]+(\.[0-9]+){1,3}$' then regexp_replace(v_version, '^v', '') end;
  v_key := 'fp:' || lower(fp.id) || '|' || coalesce(lower(v_version), '-') || '|' || coalesce(nullif(lower(trim(h.name)), ''), '-');

  if v_version is not null then
    select id into v_release from public.releases where project_id = w.project_id and version = v_version limit 1;
    if v_release is null then
      insert into public.releases (project_id, version) values (w.project_id, v_version) returning id into v_release;
    end if;
  end if;

  insert into public.bugs (project_id, title, description, severity, priority, status,
                           source, automation_key, release_id, created_by, area)
  values (w.project_id,
          left('[' || fp.id || '] ' || fp.title || ' | ' ||
               concat_ws(' / ', case when v_version is not null then 'v' || v_version end, h.name, h.host), 300),
          concat_ws(E'\n\n',
            nullif(trim(coalesce(w.detail, '')), ''),
            'Found by the House Monitor on ' || to_char(w.first_seen_at at time zone 'Asia/Karachi', 'DD Mon YYYY HH24:MI') || ' PKT.',
            case when fp.fix is not null then 'Recommended fix: ' || fp.fix end,
            'House health: ' || v_app || '/house-health/' || h.id,
            'Reference: cats-infra reference/FAILURE-POINTS.md#' || lower(fp.id)),
          'critical', 'high', 'open',
          'app_monitor', v_key, v_release, null,
          (select key from public.role_categories where key = fp.bug_area))
  on conflict (project_id, automation_key) where automation_key is not null do nothing
  returning id into v_bug;
  if v_bug is null then
    -- filed before (from this card, the Failure points page or the QA Console): reuse it
    select id into v_bug from public.bugs where project_id = w.project_id and automation_key = v_key;
    if p_again or w.reopened_count > 0 then
      update public.bugs set status = 'reopened' where id = v_bug and status in ('fixed', 'ready_for_retest', 'closed');
    end if;
  end if;
  update public.app_warnings set bug_id = v_bug, bug_filed_at = coalesce(bug_filed_at, now()) where id = w.id;
  return v_bug;
end;
$$;
revoke all on function public.house_file_bug(uuid, boolean) from public, anon, authenticated;
grant execute on function public.house_file_bug(uuid, boolean) to service_role;

-- 0066's trigger function, with the house branch first
create or replace function public.app_warnings_file_bug_trg()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.source like 'house:%' then
    if new.status <> 'open' or not new.active or new.kind <> 'house_s1' then return null; end if;
    if tg_op = 'UPDATE' and (old.status = 'closed' or not old.active) then
      perform public.house_file_bug(new.id, true);
    elsif new.bug_filed_at is null then
      perform public.house_file_bug(new.id, false);
    end if;
    return null;
  end if;
  if new.status <> 'open' or not new.active
     or not public.app_warning_files_bug(new.kind, new.severity, new.source, new.active) then
    return null;
  end if;
  if tg_op = 'UPDATE' and (old.status = 'closed' or not old.active) then
    perform public.app_warning_file_bug(new.id, true);   -- it came back
  elsif new.bug_filed_at is null then
    perform public.app_warning_file_bug(new.id, false);  -- new, or just turned red
  end if;
  return null;
end;
$$;

-- 9. Levels, emails and who hears about it (keep lib/monitor/levels.ts in step) --------------------
-- 0075's category with the house branch: S1/S2 'houses' (bell + email by default), S3/S4 'houses_other'
create or replace function public.app_warning_category(p_kind text, p_severity text, p_source text, p_active boolean)
returns text
language sql immutable
set search_path = public
as $$
  select case
    when not p_active then 'negligible'
    when p_source like 'house:%' then case when p_kind in ('house_s1', 'house_s2') then 'houses' else 'houses_other' end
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

alter table public.app_warning_email_prefs drop constraint if exists app_warning_email_prefs_category_check;
alter table public.app_warning_email_prefs add constraint app_warning_email_prefs_category_check
  check (category in ('critical', 'new_crashes', 'crashlytics', 'rates', 'live_bugs', 'houses', 'houses_other', 'not_critical', 'negligible'));

create or replace function public.app_warning_emails_on(p_user uuid, p_category text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select enabled from public.app_warning_email_prefs where user_id = p_user and category = p_category),
    p_category in ('critical', 'new_crashes', 'crashlytics', 'rates', 'live_bugs', 'houses'));
$$;
revoke all on function public.app_warning_emails_on(uuid, text) from public, anon;
grant execute on function public.app_warning_emails_on(uuid, text) to authenticated, service_role;

-- 0063's notify: house cards go to QA/admin level users and link to the house; others unchanged
create or replace function public.app_warning_notify(p_id uuid, p_event text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  w public.app_warnings;
  v_project public.projects;
  v_item jsonb;
  v_cat text;
  v_told int := 0;
  v_house boolean;
  v_app text := rtrim(public.email_config('email_app_url', 'https://catalyst.umerfarooqsqa.workers.dev'), '/');
  r record;
begin
  select * into w from public.app_warnings where id = p_id;
  v_house := w.source like 'house:%';
  v_cat := public.app_warning_category(w.kind, w.severity, w.source, w.active);
  select * into v_project from public.projects where id = w.project_id;
  v_item := jsonb_build_object(
    'id', w.id, 'ref', case when v_house then 'HOUSE' else 'APP' end, 'title', w.title, 'project', v_project.name, 'project_id', v_project.id,
    'severity', w.severity, 'status', case when p_event = 'reopened' then 'reopened' else 'open' end,
    'event', 'app_warning',
    'link', v_app || case when v_house and w.action_url like '/%' then w.action_url else '/my-queue#w-' || w.id end);
  for r in
    select pr.id as user_id
      from public.profiles pr join public.roles ro on ro.key = pr.role
     where (case when v_house then ro.level in ('admin', 'manager') and ro.platform is null
                 else 'app_health' = any (pr.skills) end)
       and (ro.platform is null or ro.platform = v_project.platform)
       and public.app_warning_emails_on(pr.id, v_cat)
  loop
    begin
      insert into public.notifications (user_id, type, message, related_warning_id)
      values (r.user_id, 'app_warning',
              case when v_house then '' else v_project.name || ': ' end || w.title
                || case when p_event = 'reopened' then ' (again)' else '' end,
              w.id);
      perform public.app_warning_email(r.user_id, v_item);
      v_told := v_told + 1;
    exception when others then
      raise warning 'app_warning_notify failed for % / user %: %', p_id, r.user_id, sqlerrm;
    end;
  end loop;
  if v_told > 0 then
    update public.app_warnings set notified_at = now() where id = p_id;
  end if;
end;
$$;
revoke all on function public.app_warning_notify(uuid, text) from public, anon, authenticated;

-- 10. Adding, re-keying and revoking houses (QA/admin, from the House health page) -----------------
-- The Worker makes the key and sends only its sha256; the key itself is shown once and never stored.
create or replace function public.house_create(p_name text, p_expected_user text, p_key_hash text, p_key_prefix text)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare v_project uuid; v_id uuid;
begin
  if not public.is_qa_or_admin() then raise exception 'Only QA or an admin can add houses'; end if;
  select id into v_project from public.projects where lower(name) = 'kinetic mainserver' and platform is null limit 1;
  if v_project is null then raise exception 'Create the Kinetic MainServer project first (Failure points page)'; end if;
  insert into public.houses (name, project_id, key_hash, key_prefix, expected_user, created_by)
  values (trim(p_name), v_project, p_key_hash, p_key_prefix, nullif(trim(coalesce(p_expected_user, '')), ''), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.house_create(text, text, text, text) from public, anon;
grant execute on function public.house_create(text, text, text, text) to authenticated;

create or replace function public.house_rekey(p_id uuid, p_key_hash text, p_key_prefix text)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_qa_or_admin() then raise exception 'Only QA or an admin can change a house key'; end if;
  update public.houses set key_hash = p_key_hash, key_prefix = p_key_prefix, revoked_at = null where id = p_id;
  if not found then raise exception 'No such house'; end if;
end;
$$;
revoke all on function public.house_rekey(uuid, text, text) from public, anon;
grant execute on function public.house_rekey(uuid, text, text) to authenticated;

create or replace function public.house_revoke(p_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare h public.houses;
begin
  if not public.is_qa_or_admin() then raise exception 'Only QA or an admin can revoke a house'; end if;
  update public.houses set revoked_at = now() where id = p_id and revoked_at is null returning * into h;
  if not found then return; end if;
  -- its cards stop being true: they clear (amber ones close; red ones wait for a person)
  perform public.app_warnings_sync(h.project_id, 'house:' || h.id, '[]'::jsonb, true);
  perform public.app_warnings_sync(h.project_id, 'house:' || h.id || ':silent', '[]'::jsonb, true);
end;
$$;
revoke all on function public.house_revoke(uuid) from public, anon;
grant execute on function public.house_revoke(uuid) to authenticated;

-- 11. The house page's timeline: buckets of samples (runs as the caller, so RLS applies) ------------
create or replace function public.house_timeline(p_house uuid, p_hours int default 24, p_bucket_minutes int default 10)
returns table (bucket timestamptz, samples int, running numeric, fix_up numeric, db_link numeric,
               branches numeric, disk numeric, offset_ms numeric)
language sql stable security invoker
set search_path = public
as $$
  select to_timestamp(floor(extract(epoch from taken_at) / (p_bucket_minutes * 60)) * (p_bucket_minutes * 60)) as bucket,
         count(*)::int,
         avg(case signals ->> 'process.running' when 'true' then 100 when 'false' then 0 end),
         avg(case signals ->> 'fix.connected' when 'true' then 100 when 'false' then 0 end),
         avg(case signals ->> 'db.link' when 'true' then 100 when 'false' then 0 end),
         min(public.house_num(signals -> 'branches.connected')),
         min(public.house_num(signals -> 'disk.min_free_pct')),
         max(abs(public.house_num(signals -> 'clock.offset_ms')))
    from public.house_samples
   where house_id = p_house and taken_at >= now() - make_interval(hours => least(greatest(p_hours, 1), 48))
   group by 1 order by 1;
$$;
revoke all on function public.house_timeline(uuid, int, int) from public, anon;
grant execute on function public.house_timeline(uuid, int, int) to authenticated;
