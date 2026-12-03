// Migration 0083 (House Monitor) on PGlite with a stub of the live schema. The app_warnings functions it
// builds on are loaded from their real migrations (0060 sync, 0062 is_critical, 0075 files_bug, 0065 trigger).
// Run: npm i @electric-sql/pglite@0.2.17 in a scratch folder, then
//   node 0083_house_monitor.test.mjs <catalyst>/supabase/migrations <cats-infra>/reference/failure-points.json
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";

const MIGS = process.argv[2];
const CATALOG = JSON.parse(readFileSync(process.argv[3], "utf8").replace(/^﻿/, ""));
const db = new PGlite();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ok  ", m); } else { fail++; console.log("  FAIL", m); } };
async function refused(fn, m) {
  try { await fn(); ok(false, m + " (was allowed)"); } catch (e) { ok(true, m + " -> " + e.message.split("\n")[0]); }
}
async function as(uid, fn) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role;`); }
}
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const all = async (sql, params) => (await db.query(sql, params)).rows;

// one function or statement, as it is in a migration
function fnFrom(file, name) {
  const s = readFileSync(path.join(MIGS, file), "utf8");
  const a = s.indexOf(`create or replace function public.${name}(`);
  if (a < 0) throw new Error(`${name} not in ${file}`);
  const b = s.indexOf("\n$$;", a);
  return s.slice(a, b + 4);
}

await db.exec(`
create schema auth;
create role authenticated; create role anon; create role service_role;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.roles (key text primary key, level text, platform text);
create table public.profiles (id uuid primary key, role text references public.roles(key), skills text[] not null default '{}');
create table public.projects (id uuid primary key default gen_random_uuid(), name text, platform text, current_version text);
create table public.releases (id uuid primary key default gen_random_uuid(), project_id uuid references public.projects(id) on delete cascade, version text);
create table public.role_categories (key text primary key);
create table public.bugs (id uuid primary key default gen_random_uuid(), project_id uuid references public.projects(id) on delete cascade,
  title text, description text, severity text, priority text, status text, source text, automation_key text,
  release_id uuid, created_by uuid, area text, created_at timestamptz not null default now());
create unique index bugs_automation_key on public.bugs (project_id, automation_key) where automation_key is not null;
create table public.notifications (id uuid primary key default gen_random_uuid(), user_id uuid, type text, message text, related_warning_id uuid);
create table public.test_emails (user_id uuid, item jsonb);
create table public.app_warning_email_prefs (user_id uuid, category text, enabled boolean,
  constraint app_warning_email_prefs_category_check check (category in ('critical')), primary key (user_id, category));
create table public.app_warnings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  source text not null, kind text not null,
  severity text not null check (severity in ('critical', 'warning')),
  fingerprint text not null, title text not null, detail text, action_url text,
  data jsonb not null default '{}'::jsonb, active boolean not null default true,
  status text not null default 'open' check (status in ('open', 'closed')),
  first_seen_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  cleared_at timestamptz, closed_by uuid, closed_at timestamptz, close_note text,
  reopened_count integer not null default 0, updated_at timestamptz not null default now(),
  notified_at timestamptz, bug_id uuid references public.bugs(id) on delete set null, bug_filed_at timestamptz,
  unique (project_id, fingerprint));
create function public.user_platform() returns text language sql stable security definer as $$
  select r.platform from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid() $$;
create function public.is_qa_or_admin() returns boolean language sql stable security definer as $$
  select coalesce((select r.level in ('admin','manager') from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid()), false) $$;
create function public.email_config(p_key text, p_default text) returns text language sql stable as $$ select p_default $$;
create function public.app_warning_email(p_user uuid, p_item jsonb) returns void language sql as $$ insert into public.test_emails values (p_user, p_item) $$;
create table public.test_app_bug_calls (id uuid, again boolean);
create function public.app_warning_file_bug(p_id uuid, p_again boolean default false) returns uuid language plpgsql as $$
  begin insert into public.test_app_bug_calls values (p_id, p_again); return null; end $$;
grant usage on schema public, auth to authenticated;

insert into public.roles values ('admin','admin',null), ('qa','manager',null), ('qa_ios','manager','ios'),
  ('android','contributor','android'), ('devops','contributor',null);
insert into public.profiles values
  ('00000000-0000-0000-0000-00000000000a','admin','{}'), ('00000000-0000-0000-0000-00000000000b','qa','{}'),
  ('00000000-0000-0000-0000-00000000000c','android','{app_health}'), ('00000000-0000-0000-0000-00000000000d','qa_ios','{}'),
  ('00000000-0000-0000-0000-00000000000e','devops','{app_health}');
insert into public.role_categories values ('devops'), ('backend'), ('database'), ('app_health');
`);
await db.exec(fnFrom("0062_critical_categories.sql", "app_warning_is_critical"));
await db.exec(fnFrom("0075_crashlytics_tab.sql", "app_warning_category"));
await db.exec(fnFrom("0075_crashlytics_tab.sql", "app_warning_files_bug"));
await db.exec(fnFrom("0060_notification_fixes.sql", "app_warnings_sync"));
await db.exec(`create function public.app_warning_notify(p_id uuid, p_event text) returns void language sql as $$ select null::void $$;`);

const QA = "00000000-0000-0000-0000-00000000000b", ADMIN = "00000000-0000-0000-0000-00000000000a";
const DEV = "00000000-0000-0000-0000-00000000000c", QIOS = "00000000-0000-0000-0000-00000000000d", DEVOPS = "00000000-0000-0000-0000-00000000000e";
const KEY = "a".repeat(64), KEY2 = "b".repeat(64);

const sql = readFileSync(path.join(MIGS, "0083_house_monitor.sql"), "utf8");
await db.exec(sql);
// 0065's trigger, on 0083's trigger function
await db.exec(`create trigger trg_app_warnings_file_bug after insert or update of status, active, severity, kind, source, project_id
  on public.app_warnings for each row execute function public.app_warnings_file_bug_trg();`);
await as(QA, () => refused(() => db.query(`select public.house_create('QA Box', 'kinetic', $1, 'hm_aaaa')`, [KEY]),
  "no house before the Kinetic MainServer project exists"));
await db.exec(`insert into public.projects (id, name, platform) values
  ('20000000-0000-0000-0000-000000000001', 'Kinetic MainServer', null),
  ('10000000-0000-0000-0000-000000000001', 'AKD Trade Pro', 'android');`);
const KP = "20000000-0000-0000-0000-000000000001", AP = "10000000-0000-0000-0000-000000000001";

const loaded = await one(`select public.fp_catalog_load($1::jsonb) r`, [JSON.stringify({ asOf: CATALOG.asOf, entries: CATALOG.entries })]);
const nRules = CATALOG.entries.reduce((n, e) => n + (e.monitor || []).length, 0);
ok(loaded.r.entries === CATALOG.entries.length && loaded.r.rules === nRules, `catalog loads: ${loaded.r.entries} entries, ${loaded.r.rules} rules`);
await db.exec(sql);
ok((await one(`select count(*)::int n from public.house_rules`)).n === nRules, "applies twice (rules kept)");
await db.query(`select public.fp_catalog_load($1::jsonb)`, [JSON.stringify({ asOf: CATALOG.asOf, entries: CATALOG.entries })]);
ok((await one(`select count(*)::int n from public.house_rules`)).n === nRules, "loading again replaces the rules, no duplicates");
ok((await one(`select bug_area from public.fp_catalog where id = 'FP-MS-01'`)).bug_area === "backend", "fix-session failure points file under backend");
// the generated seed (scripts/sync-failure-points.mjs) loads the same rules
await db.exec(readFileSync(path.join(MIGS, "..", "seed", "fp_catalog_load.sql"), "utf8"));
ok((await one(`select count(*)::int n from public.house_rules`)).n === nRules
   && (await one(`select rules_version v from public.house_monitor_config`)).v === CATALOG.asOf, "supabase/seed/fp_catalog_load.sql loads the same rules");

// houses ----------------------------------------------------------------------------------------
const HID = (await as(QA, () => one(`select public.house_create(' QA Box ', 'kinetic', $1, 'hm_aaaa') id`, [KEY]))).id;
ok(!!HID, "QA adds a house");
await as(DEV, () => refused(() => db.query(`select public.house_create('Other', null, $1, 'hm_bbbb')`, [KEY2]), "a developer can't add a house"));
await as(QA, () => refused(() => db.query(`select public.house_create('qa box', null, $1, 'hm_bbbb')`, [KEY2]), "house names are unique (any case)"));
ok((await as(QA, () => all(`select id, name from public.houses`))).length === 1, "QA sees the house");
ok((await as(ADMIN, () => all(`select id from public.houses`))).length === 1, "an admin sees the house");
ok((await as(DEV, () => all(`select id from public.houses`))).length === 0, "an Android developer sees no houses");
ok((await as(QIOS, () => all(`select id from public.houses`))).length === 0, "iOS QA (platform-bound) sees no houses");
await as(QA, () => refused(() => db.query(`select key_hash from public.houses`), "nobody reads the key hash"));
await as(QA, () => refused(() => db.query(`update public.houses set name = 'x'`), "QA can't write houses directly"));
await as(QA, () => refused(() => db.query(`select public.house_ingest($1, '[]', '{}')`, [KEY]), "only the service role ingests"));

const ingest = async (samples, meta = {}, key = KEY) =>
  (await one(`select public.house_ingest($1, $2::jsonb, $3::jsonb) r`, [key, JSON.stringify(samples), JSON.stringify(meta)])).r;
const at = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString();
const sample = (minAgo, signals) => ({ taken_at: at(minAgo), signals });
const card = (fp, src = "") => one(`select * from public.app_warnings where fingerprint = $1 and source = $2`, [`fp:${fp}:${HID}`, `house:${HID}${src}`]);
const META = { agent_version: "1.0.0", mainserver_version: "v8.2.4.2", host: "QABOX" };
const market = (on) => db.exec(on
  ? `update public.house_monitor_config set market_days = '{1,2,3,4,5,6,7}', market_open = '00:00', market_close = '23:59:59'`
  : `update public.house_monitor_config set market_days = '{}'`);
const HEALTHY = { "process.running": true, "fix.connected": true, "db.link": true, "disk.min_free_pct": 60, "ports.missing": 0 };

ok((await ingest([sample(1, HEALTHY)], META, "c".repeat(64))).error === "unknown_key", "a wrong key is refused");

// MS-01 during market hours: S1 after 2 samples, files one bug with the page's key -----------------
await market(true);
let r = await ingest([sample(30, HEALTHY)], META);
ok(r.ok && r.accepted === 1 && r.server_time && r.rules_version === CATALOG.asOf, "a healthy push is accepted and returns server time + rules version");
ok((await one(`select count(*)::int n from public.app_warnings`)).n === 0, "healthy: no cards");
const down28 = sample(28, { ...HEALTHY, "fix.connected": false });
await ingest([down28], META);
ok(!(await card("FP-MS-01")), "FIX down for 1 sample: no card yet (forSamples 2)");
await ingest([down28], META);
ok(!(await card("FP-MS-01")), "the same sample sent twice is counted once");
await ingest([sample(26, { ...HEALTHY, "fix.connected": false })], META);
let c = await card("FP-MS-01");
ok(c && c.kind === "house_s1" && c.severity === "critical" && c.status === "open", "FIX down for 2 samples in market hours: S1 card");
ok(c && c.action_url === `/house-health/${HID}` && c.title.startsWith("QA Box: "), "the card names the house and links to it");
ok((await one(`select public.app_warning_category($1, $2, $3, true) c`, [c.kind, c.severity, c.source])).c === "houses", "category: houses");
const expectKey = "fp:" + ["FP-MS-01", "8.2.4.2", "QA Box"].map((s) => s.trim().toLowerCase()).join("|");
let bug = await one(`select * from public.bugs where automation_key = $1`, [expectKey]);
ok(bug && c.bug_id === bug.id, `S1 files one bug with the Failure points page's key (${expectKey})`);
ok(bug && bug.source === "app_monitor" && bug.severity === "critical" && bug.area === "backend" && bug.project_id === KP, "the bug: app_monitor, critical, backend, Kinetic project");
ok(bug && bug.title.startsWith("[FP-MS-01] ") && bug.title.includes("v8.2.4.2 / QA Box / QABOX"), "the bug title matches the page's form");
ok(!!(await one(`select id from public.releases where project_id = $1 and version = '8.2.4.2'`, [KP])), "the version becomes a release");
ok((await one(`select count(*)::int n from public.test_app_bug_calls`)).n === 0, "house cards don't go through the app card filer");

// still down: no second bug. Up again: the red card clears but waits for a person.
await ingest([sample(24, { ...HEALTHY, "fix.connected": false })], META);
ok((await one(`select count(*)::int n from public.bugs`)).n === 1, "still down: no second bug");
await ingest([sample(22, { ...HEALTHY, "fix.connected": null, "db.link": true })], META);
ok((await card("FP-MS-01")).active, "a signal not collected (null) keeps the card as it was");
await ingest([sample(20, HEALTHY)], META);
c = await card("FP-MS-01");
ok(!c.active && c.status === "open", "FIX up again: the S1 card clears and waits for a person");
await db.exec(`update public.app_warnings set status = 'closed' where id = '${c.id}'; update public.bugs set status = 'fixed';`);
await ingest([sample(18, { ...HEALTHY, "fix.connected": false }), sample(16, { ...HEALTHY, "fix.connected": false })], META);
c = await card("FP-MS-01");
ok(c.active && c.status === "open" && c.reopened_count === 1, "it came back: the card reopens");
ok((await one(`select count(*)::int n, max(status) s from public.bugs`)).n === 1 && (await one(`select status from public.bugs`)).status === "reopened",
  "it came back: the same bug is reopened, not filed again");
await ingest([sample(15, HEALTHY)], META);

// Filed from the Failure points page first: the monitor reuses that bug --------------------------
await db.query(`insert into public.bugs (project_id, title, status, source, automation_key) values ($1, 'by hand', 'open', 'manual', $2)`,
  [KP, "fp:" + ["FP-MS-21", "8.2.4.2", "QA Box"].map((s) => s.toLowerCase()).join("|")]);
for (const m of [14, 13, 12, 11]) await ingest([sample(m, { ...HEALTHY, "process.modal": true })], META);
c = await card("FP-MS-21");
ok(c && c.kind === "house_s1" && (await one(`select title from public.bugs where id = $1`, [c.bug_id])).title === "by hand",
  "stuck on a dialog for 4 samples: S1, and the bug filed by hand is reused");
await ingest([sample(10, HEALTHY)], META);

// Amber: S2 closes itself when it clears; S3/S4 are 'houses_other' ---------------------------------
await ingest([sample(9, { ...HEALTHY, "disk.min_free_pct": 5 })], META);
c = await card("FP-MS-15");
ok(c && c.kind === "house_s2" && c.severity === "warning" && !c.bug_id, "disk under 10%: S2 amber card, no bug");
ok(c && c.detail.includes("disk.min_free_pct lte 10 (now 5)"), "the card says which rule and the value now");
await ingest([sample(8, HEALTHY)], META);
c = await card("FP-MS-15");
ok(!c.active && c.status === "closed", "disk fine again: the amber card closes itself");

await market(false);
await ingest([sample(7, { ...HEALTHY, "fix.connected": false }), sample(6, { ...HEALTHY, "fix.connected": false })], META);
c = await card("FP-MS-01");
ok(c.kind === "house_s3" && c.severity === "warning", "FIX down outside market hours: S3, amber");
ok((await one(`select public.app_warning_category($1, $2, $3, true) c`, [c.kind, c.severity, c.source])).c === "houses_other", "S3 is 'houses_other'");
await ingest([sample(5.5, HEALTHY)], META);
await market(true);

// Log rule with a hold window (MS-18: VPN lines, held 60 minutes) --------------------------------
await ingest([sample(200, { ...HEALTHY, "log.FP-MS-18": 2 })], META);
ok((await card("FP-MS-18"))?.active, "a VPN line in ErrorLogs: MS-18 card");
await ingest([sample(170, { ...HEALTHY, "log.FP-MS-18": 0 })], META);
ok((await card("FP-MS-18"))?.active, "30 min later, no new line: still held");
await ingest([sample(130, { ...HEALTHY, "log.FP-MS-18": 0 })], META);
ok(!(await card("FP-MS-18")).active, "70 min later: the hold ran out and it clears");

// Server-side signals are not taken from the agent ------------------------------------------------
await ingest([sample(5, { ...HEALTHY, "house.silent_minutes": 99 })], META);
ok(!(await card("FP-MS-19")), "house.silent_minutes sent by an agent is ignored (the sweep decides)");

// Silent house -----------------------------------------------------------------------------------
await db.exec(`update public.houses set last_seen_at = now() - interval '10 minutes'`);
r = (await one(`select public.house_monitor_sweep() r`)).r;
c = await card("FP-MS-19", ":silent");
ok(r.silent === 1 && c && c.kind === "house_s2" && c.active, "no push for 10 min in market hours (FIX was up): S2 'not reporting' card");
ok(!!(await one(`select silent_since from public.houses`)).silent_since, "silent_since is set");
await db.exec(`update public.houses set last_seen_at = now() - interval '10 minutes', last_state = last_state || '{"fix.connected": false}'`);
await one(`select public.house_monitor_sweep()`);
c = await card("FP-MS-19", ":silent");
ok(c.kind === "house_s1" && c.bug_id, "silent while FIX was last seen down: S1 and a bug");
await ingest([sample(1, HEALTHY)], META);
c = await card("FP-MS-19", ":silent");
ok(!c.active && !(await one(`select silent_since from public.houses`)).silent_since, "a push clears 'not reporting'");

// Deploy incidents -------------------------------------------------------------------------------
await ingest([], { ...META, incidents: [{ file: "incident-20261202-1010.json", action: "Deploy", result: "Failed",
  toVersion: "8.2.4.3", matched: ["FP-DP-H1", "FP-NOPE-1"], message: "Could not read Release from GitHub" }] });
const inc = await one(`select * from public.app_warnings where source = $1`, [`house:${HID}:deploy`]);
ok(inc && inc.fingerprint === "incident:incident-20261202-1010.json:FP-DP-H1" && inc.data.version === "8.2.4.3", "a deploy incident becomes a card (unknown ids skipped)");
await ingest([sample(0.5, HEALTHY)], META);
ok((await one(`select active from public.app_warnings where id = $1`, [inc.id])).active, "incident cards stay until a person closes them");

// Who hears about it (the real 0083 notify, with the email stub) ---------------------------------
await db.exec(`truncate public.notifications, public.test_emails`);
await db.exec(`delete from public.app_warnings`);
await db.exec(`delete from public.house_samples`);
await db.exec(`update public.houses set rule_state = '{}'`);
await ingest([sample(4, { ...HEALTHY, "disk.min_free_pct": 3 })], META);
const told = (await all(`select user_id from public.notifications order by user_id`)).map((x) => x.user_id);
ok(told.length === 2 && told.includes(QA) && told.includes(ADMIN), "S2 rings QA and admins only (not iOS QA, not App health developers)");
ok((await one(`select count(*)::int n from public.test_emails`)).n === 2, "and emails them");
const item = (await one(`select item from public.test_emails limit 1`)).item;
ok(item.ref === "HOUSE" && item.link.endsWith(`/house-health/${HID}`), "the email links to the house");
await db.exec(`insert into public.app_warning_email_prefs values ('${QA}', 'houses', false)`);
ok(true, "the email prefs accept 'houses'");
await db.exec(`truncate public.notifications; delete from public.app_warnings;`);
await ingest([sample(3, { ...HEALTHY, "disk.min_free_pct": 2, "clock.unsynced": true })], META);
ok((await all(`select user_id from public.notifications`)).length === 1, "switched off: QA isn't told, the admin is");
await db.exec(`truncate public.notifications; delete from public.app_warnings where source like 'house:%'`);
await db.query(`insert into public.app_warnings (project_id, source, kind, severity, fingerprint, title) values ($1, 'crashlytics', 'new_crash', 'critical', 'x', 'crash')`, [AP]);
ok((await one(`select public.app_warning_category('new_crash', 'critical', 'crashlytics', true) c`)).c === "crashlytics", "app cards keep their category");
await db.exec(`select public.app_warning_notify(id, 'new') from public.app_warnings where fingerprint = 'x'`);
const appTold = (await all(`select user_id from public.notifications`)).map((x) => x.user_id);
ok(appTold.length === 2 && appTold.includes(DEV) && appTold.includes(DEVOPS), "app cards still ring App health members only");

// Timeline, roll-up, retention, revoke -----------------------------------------------------------
const tl = await as(QA, () => all(`select * from public.house_timeline($1, 24, 10)`, [HID]));
ok(tl.length >= 1 && tl.some((b) => Number(b.disk) === 2), "QA reads the timeline");
ok((await as(DEV, () => all(`select * from public.house_timeline($1, 24, 10)`, [HID]))).length === 0, "a developer's timeline is empty (RLS)");
await db.query(`insert into public.house_samples (house_id, taken_at, signals) values ($1, now() - interval '3 days', '{}')`, [HID]);
await one(`select public.house_monitor_sweep()`);
ok((await one(`select count(*)::int n from public.house_samples where taken_at < now() - interval '48 hours'`)).n === 0, "samples older than 48 h are deleted");
ok((await one(`select count(*)::int n from public.house_history`)).n >= 1, "the sweep rolls samples up by hour");

await as(DEV, () => refused(() => db.query(`select public.house_revoke($1)`, [HID]), "a developer can't revoke"));
await as(QA, () => db.query(`select public.house_revoke($1)`, [HID]));
ok((await ingest([sample(0.2, HEALTHY)], META)).error === "unknown_key", "a revoked key is refused");
ok((await one(`select count(*)::int n from public.app_warnings where source = $1 and active`, [`house:${HID}`])).n === 0, "revoking clears the house's cards");
await one(`select public.house_monitor_sweep()`);
ok(!(await card("FP-MS-19", ":silent"))?.active, "a revoked house is never 'not reporting'");
await as(QA, () => db.query(`select public.house_rekey($1, $2, 'hm_bbbb')`, [HID, KEY2]));
ok((await ingest([sample(0.1, HEALTHY)], META, KEY2)).ok, "a new key brings it back");

// 0084: houses enrol themselves, QA approves -----------------------------------------------------
console.log("\n0084 house enrolment");
const sql84 = readFileSync(path.join(MIGS, "0084_house_enrol.sql"), "utf8");
await db.exec(sql84);
await db.exec(sql84);
ok(true, "0084 applies twice");
const K3 = "c".repeat(64), K4 = "d".repeat(64), K5 = "e".repeat(64);
const enrol = async (name, key, host = "HOUSE-PC") =>
  (await one(`select public.house_enrol($1, $2, 'hm_test', $3) r`, [name, key, host])).r;
await as(QA, () => refused(() => db.query(`select public.house_enrol('x', $1, 'hm_x', 'PC')`, [K3]), "only the service role enrols"));
ok((await enrol("", K3)).status === "bad" && (await enrol("Alpha", "nothex")).status === "bad", "bad name or hash refused");

let e = await enrol(" Alpha ", K3);
ok(e.status === "pending" && e.known === false, "a new house enrols as pending (not known)");
const AID = (await one(`select id from public.houses where name = 'Alpha'`)).id;
ok((await ingest([sample(0.1, HEALTHY)], META, K3)).error === "unknown_key", "a pending house can't push");
const before = (await one(`select pending_at from public.houses where id = $1`, [AID])).pending_at;
ok((await enrol("alpha", K3)).status === "pending"
   && +(await one(`select pending_at from public.houses where id = $1`, [AID])).pending_at === +before, "enrolling again changes nothing");
const seen = await as(QA, () => one(`select pending_key_prefix, pending_host, enrolled, approved_at from public.houses where id = $1`, [AID]));
ok(seen.pending_host === "HOUSE-PC" && seen.enrolled === true && seen.approved_at === null, "QA sees who is waiting");
await as(QA, () => refused(() => db.query(`select pending_key_hash from public.houses`), "nobody reads the pending hash"));
await as(DEV, () => refused(() => db.query(`select public.house_approve($1)`, [AID]), "a developer can't approve"));
await as(QA, () => db.query(`select public.house_approve($1)`, [AID]));
ok((await ingest([sample(0.1, HEALTHY)], META, K3)).ok, "approved: the house's own key pushes");
ok((await enrol("Alpha", K3)).status === "active", "enrol after approval says active");
await as(QA, () => refused(() => db.query(`select public.house_approve($1)`, [AID]), "nothing left to approve"));
ok((await enrol("Beta", K3)).status === "key_in_use", "one key can't enrol a second house");

e = await enrol("QA BOX", K4, "NEW-PC");
ok(e.status === "pending" && e.known === true, "a known house (any case) waits with the new key");
ok((await ingest([sample(0.05, HEALTHY)], META, KEY2)).ok, "its old key works until approval");
await as(ADMIN, () => db.query(`select public.house_approve($1)`, [HID]));
ok((await one(`select host from public.houses where id = $1`, [HID])).host === "NEW-PC", "approval records the new PC");
ok((await ingest([sample(0.04, HEALTHY)], META, K4)).ok && (await ingest([sample(0.03, HEALTHY)], META, KEY2)).error === "unknown_key",
   "approval swaps the key: new works, old refused");

await enrol("Typo house", K5);
const TID = (await one(`select id from public.houses where name = 'Typo house'`)).id;
await as(QA, () => db.query(`select public.house_reject($1)`, [TID]));
ok(!(await one(`select id from public.houses where id = $1`, [TID])), "rejecting a new house removes it");
await enrol("Alpha", K5);
await as(QA, () => db.query(`select public.house_reject($1)`, [AID]));
const a2 = await one(`select pending_key_hash, revoked_at from public.houses where id = $1`, [AID]);
ok(a2 && a2.pending_key_hash === null && (await ingest([sample(0.02, HEALTHY)], META, K3)).ok, "rejecting on a known house keeps it and its key");
await as(QA, () => db.query(`select public.house_revoke($1)`, [AID]));
ok((await enrol("Alpha", K3)).status === "revoked", "a revoked key says revoked");

const hex = (i) => i.toString(16).padStart(64, "0");
let busy = null;
for (let i = 1; i <= 40 && !busy; i++) { const r = await enrol(`Flood ${i}`, hex(i)); if (r.status === "busy") busy = i; }
ok(busy !== null && busy <= 31, `a flood is cut off (busy at request ${busy})`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
