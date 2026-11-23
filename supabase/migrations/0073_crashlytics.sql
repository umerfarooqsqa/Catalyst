-- =====================================================================
-- 0073: Firebase Crashlytics in the app monitor (2026-11-19, asked by the user: "send firebase
-- crashlytics to my catalyst bug portal")
--
-- Decided with the user:
--   - cloud pull: the app monitor reads each app's top Crashlytics issues itself, with a
--     service-account key kept in Vault (like the Play keys). No Blaze plan, no Cloud Function.
--   - new FATAL issues (crashes, ANRs) first seen in the version QA is testing or in the live
--     version become "New crashes" cards, and so bugs (0066 files that tab: source app_monitor,
--     area app_health, the issue's version). Non-fatal issues are listed only (Not critical).
--
-- Google has no documented read API for Crashlytics. The Worker uses the one Firebase's own CLI
-- uses (firebasecrashlytics.googleapis.com/v1alpha, reports/topIssues): see
-- lib/monitor/crashlytics.ts. If Google changes it, the check fails visibly (a Negligible
-- "monitor_crashlytics" note and, after a while, "Crashlytics checks have stopped").
--
-- Pieces:
--   1. crashlytics_keys + crashlytics_key_put/delete/secret (Vault, admin only), as play_keys.
--   2. crashlytics_apps: the Firebase apps each key reaches (listed daily by the Worker), linked
--      to a project by package (Android) or bundle id (iOS): crashlytics_match().
--   3. a third check, 'crashlytics', per linked project; interval crashlytics_minutes (60).
--      monitor_claim / monitor_done / the sweep use monitor_every() for each check's interval.
--      app_monitor_sync_project now manages only play/vitals (it deleted every check of a
--      non-Android project, which would have dropped the iOS Crashlytics checks).
--   4. bugs filed from these cards say "Firebase Crashlytics" (app_warning_file_bug).
-- =====================================================================

-- 1. Settings ------------------------------------------------------------------------------
alter table public.app_monitor_config
  add column if not exists crashlytics_minutes integer not null default 60,
  add column if not exists crashlytics_days integer not null default 7;
comment on column public.app_monitor_config.crashlytics_minutes is 'Crashlytics check every (minutes).';
comment on column public.app_monitor_config.crashlytics_days is 'Crashlytics issues with events in the last N days are read (Google allows up to 90).';

-- the check's interval, in one place (was a case in claim, done and the sweep)
create or replace function public.monitor_every(p_check text)
returns interval
language sql stable security definer
set search_path = public
as $$
  select make_interval(mins => case p_check
                                 when 'vitals' then c.vitals_minutes
                                 when 'crashlytics' then c.crashlytics_minutes
                                 else c.play_minutes end)
    from public.app_monitor_config c
$$;
revoke all on function public.monitor_every(text) from public, anon, authenticated;
grant execute on function public.monitor_every(text) to service_role;

-- 2. The third check -------------------------------------------------------------------------
do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_constraint
     where conrelid = 'public.app_monitor_checks'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%play%vitals%'
  loop
    execute format('alter table public.app_monitor_checks drop constraint %I', v_name);
  end loop;
end;
$$;
alter table public.app_monitor_checks
  add constraint app_monitor_checks_check_check check ("check" in ('play', 'vitals', 'crashlytics'));

-- 3. Keys, encrypted in Vault ------------------------------------------------------------------
create table if not exists public.crashlytics_keys (
  id               uuid primary key default gen_random_uuid(),
  name             text not null unique,
  client_email     text not null unique,
  gcp_project      text,
  vault_secret_id  uuid not null,
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  apps_checked_at  timestamptz,           -- when the Worker last listed the Firebase apps it reaches
  last_ok_at       timestamptz,
  last_error       text
);

-- The Firebase apps a key reaches. bundle = Android package or iOS bundle id.
create table if not exists public.crashlytics_apps (
  app_id            text primary key,    -- Firebase app id, 1:<project number>:android:<hash>
  key_id            uuid not null references public.crashlytics_keys(id) on delete cascade,
  firebase_project  text not null,       -- project id, for console links
  project_number    text not null,
  platform          text not null check (platform in ('android', 'ios')),
  bundle            text not null,
  display_name      text,
  project_id        uuid references public.projects(id) on delete set null,
  seen_at           timestamptz not null default now()
);
create index if not exists crashlytics_apps_project on public.crashlytics_apps (project_id);

create or replace function public.crashlytics_key_put(p_name text, p_key jsonb)
returns uuid
language plpgsql security definer
set search_path = public, vault
as $$
declare
  v_email  text := p_key ->> 'client_email';
  v_row    public.crashlytics_keys;
  v_secret uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can add Crashlytics keys';
  end if;
  if coalesce(p_key ->> 'type', '') <> 'service_account' or v_email is null
     or coalesce(p_key ->> 'private_key', '') not like '-----BEGIN PRIVATE KEY-----%' then
    raise exception 'This is not a Google service-account key (JSON with type service_account, client_email and private_key)';
  end if;
  select * into v_row from public.crashlytics_keys where client_email = v_email;
  if found then
    perform vault.update_secret(v_row.vault_secret_id, p_key::text);
    update public.crashlytics_keys
       set name = coalesce(nullif(trim(p_name), ''), name), gcp_project = p_key ->> 'project_id',
           apps_checked_at = null, last_error = null
     where id = v_row.id;
    return v_row.id;
  end if;
  v_secret := vault.create_secret(p_key::text, 'crashlytics_key_' || replace(v_email, '@', '_at_'),
                                  'Firebase Crashlytics service-account key (catalyst app monitor)');
  insert into public.crashlytics_keys (name, client_email, gcp_project, vault_secret_id, created_by)
  values (coalesce(nullif(trim(p_name), ''), split_part(v_email, '@', 1)), v_email,
          p_key ->> 'project_id', v_secret, auth.uid())
  returning id into v_row.id;
  return v_row.id;
end;
$$;

-- 4. Linking apps to projects, and their checks -----------------------------------------------
-- Android apps by package, iOS apps by bundle id (both unique per project). Every linked
-- project gets a 'crashlytics' check; a project no app links to any more loses it.
create or replace function public.crashlytics_match()
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  update public.crashlytics_apps a
     set project_id = (select p.id from public.projects p
                        where p.platform = a.platform
                          and case when a.platform = 'ios' then p.ios_bundle_id else p.android_package end = a.bundle
                        order by p.created_at limit 1)
   where a.project_id is distinct from (select p.id from public.projects p
                        where p.platform = a.platform
                          and case when a.platform = 'ios' then p.ios_bundle_id else p.android_package end = a.bundle
                        order by p.created_at limit 1);
  insert into public.app_monitor_checks (project_id, "check")
  select distinct a.project_id, 'crashlytics' from public.crashlytics_apps a where a.project_id is not null
  on conflict (project_id, "check") do nothing;
  delete from public.app_monitor_checks c
   where c."check" = 'crashlytics'
     and not exists (select 1 from public.crashlytics_apps a where a.project_id = c.project_id);
end;
$$;

create or replace function public.crashlytics_key_delete(p_id uuid)
returns void
language plpgsql security definer
set search_path = public, vault
as $$
declare v_secret uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can remove Crashlytics keys';
  end if;
  delete from public.crashlytics_keys where id = p_id returning vault_secret_id into v_secret;
  if v_secret is not null then
    delete from vault.secrets where id = v_secret;
  end if;
  perform public.crashlytics_match();   -- its apps are gone (cascade): drop their checks
end;
$$;

-- The key JSON, for the monitor job only (service role).
create or replace function public.crashlytics_key_secret(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, vault
as $$
  select ds.decrypted_secret::jsonb
    from public.crashlytics_keys k join vault.decrypted_secrets ds on ds.id = k.vault_secret_id
   where k.id = p_id
$$;

-- Play and vitals stay for Android projects with a package; Crashlytics follows crashlytics_match.
create or replace function public.app_monitor_sync_project(p_project uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.projects where id = p_project and platform = 'android' and android_package is not null) then
    insert into public.app_monitor_checks (project_id, "check")
    values (p_project, 'play'), (p_project, 'vitals')
    on conflict (project_id, "check") do nothing;
  else
    delete from public.app_monitor_checks where project_id = p_project and "check" in ('play', 'vitals');
  end if;
  perform public.crashlytics_match();
end;
$$;

-- an iOS bundle id set or changed on a project links (or unlinks) its Crashlytics app at once
drop trigger if exists trg_projects_monitor on public.projects;
create trigger trg_projects_monitor
  after insert or update of current_version, android_package, ios_bundle_id, platform on public.projects
  for each row execute function public.projects_monitor_change();

-- 5. The queue ---------------------------------------------------------------------------------
-- package = the iOS bundle id for an iOS project's Crashlytics check
create or replace function public.monitor_claim(p_limit integer default 1)
returns table (project_id uuid, "check" text, project_name text, package text, current_version text,
               house_slug text, last_ok_at timestamptz)
language plpgsql security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  cfg public.app_monitor_config;
begin
  select * into cfg from public.app_monitor_config;
  if not cfg.enabled then
    return;
  end if;
  -- a claim older than 10 minutes is a run that died (timeout, request limit): a failed attempt
  update public.app_monitor_checks c
     set claimed_at = null, last_run_at = c.claimed_at, attempts = c.attempts + 1,
         last_error = 'The previous check didn''t finish (it ran too long or hit Cloudflare''s request limit).',
         next_due_at = now() + least(public.monitor_every(c."check"),
                                     make_interval(mins => (15 * power(2, least(c.attempts, 4)))::int))
   where c.claimed_at < now() - interval '10 minutes';
  return query
  with due as (
    select c.project_id, c."check"
      from public.app_monitor_checks c
     where c.next_due_at <= now() and c.claimed_at is null
     order by c.next_due_at
     limit p_limit
     for update skip locked
  ), upd as (
    update public.app_monitor_checks c set claimed_at = now()
      from due where c.project_id = due.project_id and c."check" = due."check"
    returning c.project_id, c."check", c.last_ok_at
  )
  select u.project_id, u."check", p.name,
         case when p.platform = 'ios' then p.ios_bundle_id else p.android_package end,
         p.current_version, p.house_slug, u.last_ok_at
    from upd u join public.projects p on p.id = u.project_id;
end;
$$;

create or replace function public.monitor_done(p_project uuid, p_check text, p_ok boolean, p_error text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_every interval := public.monitor_every(p_check);
begin
  update public.app_monitor_checks c
     set claimed_at = null, last_run_at = now(), last_error = p_error,
         last_ok_at = case when p_ok then now() else c.last_ok_at end,
         attempts = case when p_ok then 0 else c.attempts + 1 end,
         -- monitor_request during the run (version / target SDK changed) moved next_due_at past the claim: keep it
         next_due_at = case when c.claimed_at is not null and c.next_due_at > c.claimed_at then c.next_due_at
                            else now() + case when p_ok then v_every
                                              else least(v_every, make_interval(mins => (15 * power(2, least(c.attempts, 4)))::int)) end
                       end
   where c.project_id = p_project and c."check" = p_check;
end;
$$;

-- a new current version: read Crashlytics again now too (new crashes are judged against it)
create or replace function public.monitor_request(p_project uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  update public.app_monitor_checks set next_due_at = now(), attempts = 0
   where project_id = p_project and "check" in ('play', 'crashlytics');
  if found and (select enabled from public.app_monitor_config) then
    perform public.app_monitor_kick();
  end if;
end;
$$;

-- 0061's sweep with the Crashlytics check and its key listing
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
  for i in 1 .. least(v_due + v_unadopted + least(v_keys, 1), 8) loop
    perform public.app_monitor_kick();
  end loop;
end;
$$;

-- 6. Bugs filed from Crashlytics cards say where they came from --------------------------------
create or replace function public.app_warning_file_bug(p_id uuid, p_again boolean default false)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  w public.app_warnings;
  v_release uuid;
  v_bug uuid;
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

  insert into public.bugs (project_id, title, description, severity, priority, status,
                           source, automation_key, release_id, created_by, area)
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
              || ') on ' || to_char(w.first_seen_at at time zone 'Asia/Karachi', 'DD Mon YYYY') || '.',
            case when w.action_url like 'http%' then 'Where to fix it: ' || w.action_url end,
            'App warning card: ' || v_app || '/my-queue#w-' || w.id),
          'critical', 'high', 'open',
          'app_monitor', 'app_warning:' || w.id, v_release, null,
          (select key from public.role_categories where key = 'app_health'))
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

-- 7. Access ------------------------------------------------------------------------------------
alter table public.crashlytics_keys enable row level security;
drop policy if exists crashlytics_keys_admin_select on public.crashlytics_keys;
create policy crashlytics_keys_admin_select on public.crashlytics_keys
  for select to authenticated using (public.is_admin());

alter table public.crashlytics_apps enable row level security;
drop policy if exists crashlytics_apps_admin_select on public.crashlytics_apps;
create policy crashlytics_apps_admin_select on public.crashlytics_apps
  for select to authenticated using (public.is_admin());

revoke all on function public.crashlytics_key_put(text, jsonb) from public, anon;
revoke all on function public.crashlytics_key_delete(uuid) from public, anon;
grant execute on function public.crashlytics_key_put(text, jsonb) to authenticated;
grant execute on function public.crashlytics_key_delete(uuid) to authenticated;
revoke all on function public.crashlytics_key_secret(uuid) from public, anon, authenticated;
revoke all on function public.crashlytics_match() from public, anon, authenticated;
grant execute on function public.crashlytics_key_secret(uuid) to service_role;
grant execute on function public.crashlytics_match() to service_role;
revoke all on function public.app_monitor_sync_project(uuid) from public, anon, authenticated;
revoke all on function public.monitor_request(uuid) from public, anon, authenticated;
revoke all on function public.monitor_claim(integer) from public, anon, authenticated;
revoke all on function public.monitor_done(uuid, text, boolean, text) from public, anon, authenticated;
revoke all on function public.app_monitor_sweep() from public, anon, authenticated;
grant execute on function public.monitor_request(uuid) to service_role;
grant execute on function public.monitor_claim(integer) to service_role;
grant execute on function public.monitor_done(uuid, text, boolean, text) to service_role;
