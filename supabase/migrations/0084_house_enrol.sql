-- 0084: House Monitor houses enrol themselves; QA or an admin approves them. No one handles a key.
--
-- Before (0083): QA made a key on House health, copied it, and someone pasted it on the house.
-- Now:
--   1. The agent makes its own key on first run, keeps it with DPAPI for the MainServer user, and sends
--      only its sha256 with the house name to POST /api/automation/house/enrol -> house_enrol().
--   2. The hash is parked as pending_key_hash. house_ingest and the rules route look only at key_hash, so
--      a waiting house is refused (401) and keeps its samples in its outbox (7 days).
--   3. QA or an admin presses Approve on House health -> house_approve() makes the pending hash the key.
--      The buffered samples arrive at the next push.
-- A stranger who finds the URL can only create a pending entry (capped, and rate-limited), never push
-- readings, file bugs or ring anyone.
--
-- Idempotent. Needs 0083.

alter table public.houses add column if not exists pending_key_hash   text check (pending_key_hash ~ '^[0-9a-f]{64}$');
alter table public.houses add column if not exists pending_key_prefix text;
alter table public.houses add column if not exists pending_host       text;
alter table public.houses add column if not exists pending_at         timestamptz;
alter table public.houses add column if not exists enrolled           boolean not null default false;  -- the row was made by an enrolment
alter table public.houses add column if not exists approved_at        timestamptz;

comment on column public.houses.pending_key_hash is
  'sha256 of the key a house agent made for itself and is waiting to have approved (house_approve). Never readable by users.';

-- readable by QA/admin like the other columns; never the hashes
grant select (pending_key_prefix, pending_host, pending_at, enrolled, approved_at) on public.houses to authenticated;

-- A house asks to be monitored ---------------------------------------------------------------------
create or replace function public.house_enrol(p_name text, p_key_hash text, p_key_prefix text, p_host text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  h public.houses; v_name text := trim(coalesce(p_name, '')); v_project uuid;
begin
  if char_length(v_name) not between 1 and 80 or coalesce(p_key_hash, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('status', 'bad');
  end if;

  -- already approved with this key
  select * into h from public.houses where key_hash = p_key_hash;
  if found then
    if lower(trim(h.name)) <> lower(v_name) then return jsonb_build_object('status', 'key_in_use'); end if;
    return jsonb_build_object('status', case when h.revoked_at is null then 'active' else 'revoked' end, 'known', true);
  end if;

  select * into h from public.houses where lower(trim(name)) = lower(v_name) for update;
  if found and h.pending_key_hash = p_key_hash then
    return jsonb_build_object('status', 'pending', 'known', not h.enrolled or h.approved_at is not null);
  end if;

  -- a stranger can't fill the table: at most 30 new requests an hour, 50 unapproved new houses
  if (select count(*) from public.houses where pending_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('status', 'busy');
  end if;

  if found then
    -- a known house (registered before, or reinstalled on a new PC): wait for approval of this key.
    -- Its current key, if any, keeps working until then.
    update public.houses
       set pending_key_hash = p_key_hash, pending_key_prefix = left(coalesce(p_key_prefix, ''), 12),
           pending_host = left(coalesce(p_host, ''), 64), pending_at = now()
     where id = h.id;
    return jsonb_build_object('status', 'pending', 'known', not h.enrolled or h.approved_at is not null);
  end if;

  if (select count(*) from public.houses where enrolled and approved_at is null) >= 50 then
    return jsonb_build_object('status', 'busy');
  end if;
  select id into v_project from public.projects where lower(name) = 'kinetic mainserver' and platform is null limit 1;
  if v_project is null then return jsonb_build_object('status', 'bad', 'error', 'no Kinetic MainServer project'); end if;
  -- key_hash is required and unique: a random value no key hashes to, until approval
  insert into public.houses (name, project_id, key_hash, key_prefix, enrolled,
                             pending_key_hash, pending_key_prefix, pending_host, pending_at)
  values (v_name, v_project, md5(random()::text || clock_timestamp()::text) || md5(random()::text), '-', true,
          p_key_hash, left(coalesce(p_key_prefix, ''), 12), left(coalesce(p_host, ''), 64), now());
  return jsonb_build_object('status', 'pending', 'known', false);
end;
$$;
revoke all on function public.house_enrol(text, text, text, text) from public, anon, authenticated;
grant execute on function public.house_enrol(text, text, text, text) to service_role;

-- QA or an admin approves: the waiting key becomes the house's key ---------------------------------
create or replace function public.house_approve(p_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_qa_or_admin() then raise exception 'Only QA or an admin can approve a house'; end if;
  update public.houses
     set key_hash = pending_key_hash, key_prefix = pending_key_prefix,
         host = coalesce(nullif(pending_host, ''), host), approved_at = now(), revoked_at = null,
         pending_key_hash = null, pending_key_prefix = null, pending_host = null, pending_at = null
   where id = p_id and pending_key_hash is not null;
  if not found then raise exception 'Nothing is waiting for approval on that house'; end if;
end;
$$;
revoke all on function public.house_approve(uuid) from public, anon;
grant execute on function public.house_approve(uuid) to authenticated;

-- ... or rejects: a new, never-approved house is removed; a known house just drops the request -------
create or replace function public.house_reject(p_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_qa_or_admin() then raise exception 'Only QA or an admin can reject a house'; end if;
  delete from public.houses where id = p_id and enrolled and approved_at is null and last_seen_at is null;
  if found then return; end if;
  update public.houses set pending_key_hash = null, pending_key_prefix = null, pending_host = null, pending_at = null
   where id = p_id;
end;
$$;
revoke all on function public.house_reject(uuid) from public, anon;
grant execute on function public.house_reject(uuid) to authenticated;
