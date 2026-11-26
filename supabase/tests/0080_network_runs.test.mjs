// Migration 0080 (network_runs) on PGlite with a stub of the live schema.
// Run: npm i @electric-sql/pglite@0.2.17 in a scratch folder, then node 0080_network_runs.test.mjs supabase/migrations/0080_network_runs.sql
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const MIG = process.argv[2];
const db = new PGlite();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ok  ", m); } else { fail++; console.log("  FAIL", m); } };
async function refused(sql, m) {
  try { await db.exec(sql); ok(false, m + " (was allowed)"); } catch (e) { ok(true, m + " -> " + e.message.split("\n")[0]); }
}
async function as(uid, fn) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role;`); }
}

await db.exec(`
create schema auth;
create role authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.roles (key text primary key, level text, platform text);
create table public.profiles (id uuid primary key, role text references public.roles(key));
create table public.projects (id uuid primary key default gen_random_uuid(), name text, platform text);
create table public.releases (id uuid primary key default gen_random_uuid(), project_id uuid references public.projects(id));
create function public.touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create function public.user_platform() returns text language sql stable security definer as $$
  select r.platform from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid() $$;
create function public.can_see_project(p uuid) returns boolean language sql stable security definer as $$
  select public.user_platform() is null or exists (select 1 from public.projects pr where pr.id = p and pr.platform = public.user_platform()) $$;
create function public.is_contributor() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid() and r.level = 'contributor') $$;
grant usage on schema public, auth to authenticated;

insert into public.roles values ('admin','admin',null), ('qa','manager',null), ('qa_ios','manager','ios'), ('android','contributor','android');
insert into public.profiles values
  ('00000000-0000-0000-0000-00000000000a','admin'), ('00000000-0000-0000-0000-00000000000b','qa'),
  ('00000000-0000-0000-0000-00000000000c','android'), ('00000000-0000-0000-0000-00000000000d','qa_ios');
insert into public.projects (id, name, platform) values
  ('10000000-0000-0000-0000-000000000001','AKD Trade Pro','android'),
  ('10000000-0000-0000-0000-000000000002','AKD Trade Pro (iOS)','ios');
`);

const sql = readFileSync(MIG, "utf8");
await db.exec(sql); await db.exec(sql);
ok(true, "applies twice");
await db.exec(`grant all on public.network_runs to authenticated;`);

const P1 = "10000000-0000-0000-0000-000000000001", P2 = "10000000-0000-0000-0000-000000000002";
const QA = "00000000-0000-0000-0000-00000000000b", DEV = "00000000-0000-0000-0000-00000000000c", QIOS = "00000000-0000-0000-0000-00000000000d";

// the service role (here: the table owner, RLS bypassed) writes
await db.exec(`insert into public.network_runs (project_id, run_id, suite, verdict, checks) values
  ('${P1}', '20261125_1100', 'market_depth', 'pass', '[{"id":"feed_latency_ms","ok":true}]'),
  ('${P1}', '20261125_1101_recovery', 'recovery', 'fail', '[]'),
  ('${P2}', '20261125_1102', 'market_depth', 'warn', '[]');`);
await refused(`insert into public.network_runs (project_id, run_id) values ('${P1}', '20261125_1100')`, "same run twice is refused (upsert key)");
await refused(`insert into public.network_runs (project_id, run_id, suite) values ('${P1}', 'x', 'nonsense')`, "unknown suite refused");
await refused(`insert into public.network_runs (project_id, run_id, verdict) values ('${P1}', 'y', 'maybe')`, "unknown verdict refused");
const up = await db.query(`insert into public.network_runs (project_id, run_id, verdict) values ('${P1}', '20261125_1100', 'fail')
  on conflict (project_id, run_id) do update set verdict = excluded.verdict returning verdict`);
ok(up.rows[0].verdict === "fail", "upsert on (project, run_id) replaces the row");

const qaRows = await as(QA, () => db.query(`select run_id from public.network_runs`));
ok(qaRows.rows.length === 3, "QA sees every project's runs");
const iosRows = await as(QIOS, () => db.query(`select project_id from public.network_runs`));
ok(iosRows.rows.length === 1 && iosRows.rows[0].project_id === P2, "iOS QA sees only iOS projects' runs");
const devRows = await as(DEV, () => db.query(`select run_id from public.network_runs`));
ok(devRows.rows.length === 0, "developers see no network runs (automation is hidden from them)");
await as(QA, () => refused(`insert into public.network_runs (project_id, run_id) values ('${P1}', 'z')`, "QA can't insert (service role only)"));
const upd = await as(QA, () => db.query(`update public.network_runs set verdict = 'pass' returning id`));
ok(upd.rows.length === 0, "QA can't update (no write policy)");
await db.exec(`delete from public.projects where id = '${P2}'`).catch(() => {});
const left = await db.query(`select count(*)::int n from public.network_runs where project_id = '${P2}'`);
ok(left.rows[0].n === 0, "deleting the project deletes its runs");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
