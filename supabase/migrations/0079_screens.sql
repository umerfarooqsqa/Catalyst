-- =====================================================================
-- 0079: Screens (2026-11-24, asked by the user: "add screens section in bug portal. every
-- screen is saved for each bug and each bug should be classified by the screens")
--
-- Decided with the user:
--   - each project has its own list of screens (a project can copy another project's list);
--   - each screen keeps a reference screenshot (bucket screen-shots), and the Screens page also
--     shows each bug's own screenshots (its attachments);
--   - a bug gets its screen when it is logged or edited, from the phone capture ("Capture where
--     it happens"), from a suggestion on its text ("Classify N bugs"), or from automation;
--   - the screen is optional: a bug without one is "Not set".
--
-- screens.name_key is the name lowercased with every run of non-word characters turned into one
-- space, the same rule as aktrade's dev_knowledge._norm, so the runner's screen maps
-- (projects/<platform>/<house>/screens.json) land on the same rows.
-- bugs.screen_hint keeps a screen name that matched no screen (a capture, automation, Grok), for
-- QA to add or map later.
-- RLS: everyone who can see the project sees its screens (0034's can_see_project); QA/admin write.
-- Developers can't change a bug's screen: 0040's developer-rights trigger already refuses every
-- bug column but status.
-- =====================================================================

create table if not exists public.screens (
  id                   uuid primary key default gen_random_uuid(),
  project_id           uuid not null references public.projects (id) on delete cascade,
  name                 text not null check (length(btrim(name)) between 1 and 120),
  name_key             text generated always as (btrim(regexp_replace(lower(name), '\W+', ' ', 'g'))) stored,
  description          text,
  keywords             text[] not null default '{}',
  match_ids            text[] not null default '{}',
  reference_path       text,
  reference_updated_at timestamptz,
  sort_order           integer not null default 0,
  source               text not null default 'manual' check (source in ('manual', 'automation', 'capture')),
  created_by           uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create unique index if not exists screens_project_name_key on public.screens (project_id, name_key);
create index if not exists screens_project_idx on public.screens (project_id, sort_order);

drop trigger if exists trg_screens_updated on public.screens;
create trigger trg_screens_updated before update on public.screens
  for each row execute procedure public.touch_updated_at();

drop trigger if exists trg_audit_log on public.screens;
create trigger trg_audit_log after insert or update or delete on public.screens
  for each row execute function public.audit_log_row();

alter table public.screens enable row level security;

drop policy if exists "screens_select" on public.screens;
create policy "screens_select" on public.screens
  for select to authenticated
  using (public.can_see_project(project_id));

drop policy if exists "screens_qa_insert" on public.screens;
create policy "screens_qa_insert" on public.screens
  for insert to authenticated
  with check (public.is_qa_or_admin() and public.can_see_project(project_id));

drop policy if exists "screens_qa_update" on public.screens;
create policy "screens_qa_update" on public.screens
  for update to authenticated
  using (public.is_qa_or_admin() and public.can_see_project(project_id))
  with check (public.is_qa_or_admin() and public.can_see_project(project_id));

drop policy if exists "screens_qa_delete" on public.screens;
create policy "screens_qa_delete" on public.screens
  for delete to authenticated
  using (public.is_qa_or_admin() and public.can_see_project(project_id));

-- ---------------------------------------------------------------------
-- Bugs: the screen they happen on
-- ---------------------------------------------------------------------
alter table public.bugs
  add column if not exists screen_id uuid references public.screens (id) on delete set null,
  add column if not exists screen_hint text check (screen_hint is null or length(screen_hint) <= 120);

create index if not exists bugs_screen_idx on public.bugs (screen_id) where screen_id is not null;

-- A bug's screen must be one of its own project's screens.
create or replace function public.bugs_check_screen()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.screen_id is not null and not exists (
       select 1 from public.screens s where s.id = new.screen_id and s.project_id = new.project_id) then
    raise exception 'That screen belongs to another project' using errcode = '23514';
  end if;
  -- a bug with a screen needs no hint
  if new.screen_id is not null then
    new.screen_hint := null;
  end if;
  return new;
end;
$$;
revoke all on function public.bugs_check_screen() from public, anon, authenticated;

drop trigger if exists trg_bugs_check_screen on public.bugs;
create trigger trg_bugs_check_screen
  before insert or update of screen_id, project_id on public.bugs
  for each row execute function public.bugs_check_screen();

-- ---------------------------------------------------------------------
-- Reference screenshots: private bucket, objects "<project id>/<screen id>-<stamp>.jpg"
-- (the attachments bucket's read policy expects "<bug id>/..." paths, so screens get their own)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('screen-shots', 'screen-shots', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create or replace function public.screen_shot_project(p_name text)
returns uuid language sql immutable set search_path = public
as $$ select case when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then split_part(p_name, '/', 1)::uuid end $$;

drop policy if exists "screen_shots_read" on storage.objects;
create policy "screen_shots_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'screen-shots'
         and public.screen_shot_project(name) is not null
         and public.can_see_project(public.screen_shot_project(name)));

drop policy if exists "screen_shots_insert" on storage.objects;
create policy "screen_shots_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'screen-shots'
              and public.is_qa_or_admin()
              and public.screen_shot_project(name) is not null
              and public.can_see_project(public.screen_shot_project(name)));

drop policy if exists "screen_shots_update" on storage.objects;
create policy "screen_shots_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'screen-shots' and public.is_qa_or_admin())
  with check (bucket_id = 'screen-shots' and public.is_qa_or_admin());

drop policy if exists "screen_shots_delete" on storage.objects;
create policy "screen_shots_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'screen-shots' and public.is_qa_or_admin());
