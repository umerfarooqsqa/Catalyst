// Migration 0079 (screens) on PGlite with a stub of the live schema (20 checks).
// Run: npm i @electric-sql/pglite@0.2.17 in a scratch folder, then node 0079_screens.test.mjs supabase/migrations/0079_screens.sql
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
create schema auth; create schema storage;
create role authenticated; create role anon;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.roles (key text primary key, level text, platform text);
create table public.profiles (id uuid primary key, role text references public.roles(key));
create table public.projects (id uuid primary key default gen_random_uuid(), name text, platform text);
create table public.bugs (id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id),
  title text, status text default 'open', updated_at timestamptz default now(), closed_at timestamptz);
create table public.audit_log (id bigserial, entity_type text, entity_id uuid, action text);
create function public.touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create function public.audit_log_row() returns trigger language plpgsql security definer as $$
begin insert into public.audit_log(entity_type, entity_id, action) values (tg_table_name, (to_jsonb(coalesce(new, old))->>'id')::uuid, tg_op); return coalesce(new, old); end $$;
create function public.user_platform() returns text language sql stable security definer as $$
  select r.platform from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid() $$;
create function public.can_see_project(p uuid) returns boolean language sql stable security definer as $$
  select public.user_platform() is null or exists (select 1 from public.projects pr where pr.id = p and pr.platform = public.user_platform()) $$;
create function public.is_qa_or_admin() returns boolean language sql stable security definer as $$
  select exists (select 1 from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid() and r.level in ('admin', 'manager')) $$;
-- 0040's developer-rights rule, as live: a contributor may change only status
create function public.bugs_enforce_developer_rights() returns trigger language plpgsql security definer as $$
declare v_auto text[] := array['status', 'updated_at', 'closed_at'];
begin
  if exists (select 1 from public.profiles p join public.roles r on r.key = p.role where p.id = auth.uid() and r.level = 'contributor')
     and (to_jsonb(new) - v_auto) is distinct from (to_jsonb(old) - v_auto) then
    raise exception 'Developers can only change the status';
  end if;
  return new;
end $$;
create trigger trg_bugs_developer_rights before update on public.bugs for each row execute function public.bugs_enforce_developer_rights();
alter table public.bugs enable row level security;
create policy bugs_all on public.bugs for all to authenticated using (public.can_see_project(project_id)) with check (true);
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
grant usage on schema public, storage, auth to authenticated;
grant all on all tables in schema public, storage to authenticated;
grant all on all sequences in schema public to authenticated;

insert into public.roles values ('admin','admin',null), ('qa','manager',null), ('android','contributor','android'), ('ios','contributor','ios');
insert into public.profiles values
  ('00000000-0000-0000-0000-00000000000a','admin'), ('00000000-0000-0000-0000-00000000000b','qa'),
  ('00000000-0000-0000-0000-00000000000c','android'), ('00000000-0000-0000-0000-00000000000d','ios');
insert into public.projects (id, name, platform) values
  ('10000000-0000-0000-0000-000000000001','AKD Trade Pro','android'),
  ('10000000-0000-0000-0000-000000000002','AKD Trade Pro (iOS)','ios');
insert into public.bugs (id, project_id, title) values
  ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Depth totals wrong'),
  ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','iOS bug');
`);

const sql = readFileSync(MIG, "utf8");
await db.exec(sql); await db.exec(sql);
ok(true, "applies twice");
await db.exec(`grant all on public.screens to authenticated;`);

const QA = "00000000-0000-0000-0000-00000000000b", AND = "00000000-0000-0000-0000-00000000000c", IOS = "00000000-0000-0000-0000-00000000000d";
const P1 = "10000000-0000-0000-0000-000000000001", P2 = "10000000-0000-0000-0000-000000000002";
const B1 = "20000000-0000-0000-0000-000000000001";

await as(QA, async () => {
  await db.exec(`insert into public.screens (id, project_id, name) values
    ('30000000-0000-0000-0000-000000000001','${P1}','Symbol detail - Market Depth'),
    ('30000000-0000-0000-0000-000000000002','${P2}','Symbol detail - Market Depth')`);
});
ok(true, "QA adds screens; the same name in two projects is allowed");
const k = (await db.query(`select name_key from public.screens where id='30000000-0000-0000-0000-000000000001'`)).rows[0].name_key;
ok(k === "symbol detail market depth", `name_key normalised like dev_knowledge._norm ("${k}")`);
await as(QA, () => refused(`insert into public.screens (project_id, name) values ('${P1}','symbol  detail — market depth')`, "same name (another spelling) twice in one project refused"));
await as(QA, () => refused(`insert into public.screens (project_id, name) values ('${P1}','   ')`, "blank name refused"));

await as(QA, async () => { await db.exec(`update public.bugs set screen_hint='Depth', screen_id='30000000-0000-0000-0000-000000000001' where id='${B1}'`); });
let b = (await db.query(`select screen_id, screen_hint from public.bugs where id='${B1}'`)).rows[0];
ok(b.screen_id === "30000000-0000-0000-0000-000000000001" && b.screen_hint === null, "QA sets a bug's screen; the hint is cleared");
await as(QA, () => refused(`update public.bugs set screen_id='30000000-0000-0000-0000-000000000002' where id='${B1}'`, "a screen from another project refused"));
await as(AND, () => refused(`update public.bugs set screen_id=null where id='${B1}'`, "a developer can't change a bug's screen"));
await as(AND, async () => { await db.exec(`update public.bugs set status='in_progress' where id='${B1}'`); });
ok(true, "a developer can still change the status");

const seenAnd = await as(AND, async () => (await db.query(`select project_id from public.screens`)).rows.map((r) => r.project_id));
ok(seenAnd.length === 1 && seenAnd[0] === P1, "an Android developer sees only the Android project's screens");
const seenIos = await as(IOS, async () => (await db.query(`select project_id from public.screens`)).rows.map((r) => r.project_id));
ok(seenIos.length === 1 && seenIos[0] === P2, "an iOS developer sees only the iOS project's screens");
await as(AND, () => refused(`insert into public.screens (project_id, name) values ('${P1}','Login')`, "a developer can't add a screen"));
const upd = await as(AND, async () => (await db.query(`update public.screens set name='x' returning id`)).rows.length);
ok(upd === 0, "a developer can't rename a screen (0 rows)");

// storage policies
await as(QA, async () => { await db.exec(`insert into storage.objects (bucket_id, name) values ('screen-shots','${P1}/s1-1.jpg'), ('screen-shots','${P2}/s2-1.jpg')`); });
ok(true, "QA uploads reference shots");
await as(QA, () => refused(`insert into storage.objects (bucket_id, name) values ('screen-shots','not-a-uuid/x.jpg')`, "a path without a project id refused"));
await as(AND, () => refused(`insert into storage.objects (bucket_id, name) values ('screen-shots','${P1}/x.jpg')`, "a developer can't upload a reference shot"));
const files = await as(AND, async () => (await db.query(`select name from storage.objects where bucket_id='screen-shots'`)).rows.map((r) => r.name));
ok(files.length === 1 && files[0].startsWith(P1), "an Android developer reads only Android reference shots");

const delDev = await as(AND, async () => (await db.query(`delete from public.screens where id='30000000-0000-0000-0000-000000000001' returning id`)).rows.length);
ok(delDev === 0, "a developer can't delete a screen (0 rows)");
await as(QA, async () => { await db.exec(`delete from public.screens where id='30000000-0000-0000-0000-000000000001'`); });
b = (await db.query(`select screen_id from public.bugs where id='${B1}'`)).rows[0];
ok(b.screen_id === null, "deleting a screen leaves its bugs Not set");
const audited = (await db.query(`select count(*)::int n from public.audit_log where entity_type='screens'`)).rows[0].n;
ok(audited >= 3, `screens changes are audited (${audited} rows)`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
