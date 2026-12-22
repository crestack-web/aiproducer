-- P0 security hardening (2026-12-22 audit).
--
-- Problem: entitlement / quota / role / membership state lived in rows and
-- JSON that authenticated users could write directly via PostgREST:
--   * profiles.role = 'admin' self-promotion (admin gate also fixed in code)
--   * projects.metadata download_unlocked / session_paid paywall bypass
--   * jobs.input_data.credit_charge credit minting; deleting job rows to
--     reset quotas that count completed rows
--   * session membership self-insert as owner / role self-promotion,
--     forged system messages and audit events
--
-- Approach: guard triggers for privileged fields (server routes using the
-- user client keep working for ordinary fields; service-role writes bypass),
-- select-only RLS for tables only the service role writes, and tightened
-- session policies. Guards only fire for anon/authenticated JWT roles, so
-- service_role, migrations, and the SQL editor are unaffected.
--
-- NOTE: verify production policies/grants match the repo migrations before
-- applying (schema drift was observed); check for existing profiles with
-- role = 'admin' that should not have it.

-- ---------------------------------------------------------------------------
-- Helper: is this request coming from a client (anon/authenticated) JWT?
-- ---------------------------------------------------------------------------
create or replace function public.ap_is_client_role()
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(auth.role(), '') in ('anon', 'authenticated');
$$;

-- ---------------------------------------------------------------------------
-- profiles: no self-promotion, no client writes to plan/admin fields.
-- Uses to_jsonb so it works whether or not the drifted columns
-- (metadata / plan / subscription_plan / email) exist in this database.
-- ---------------------------------------------------------------------------
create or replace function public.ap_guard_profile_privileged()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  new_row jsonb := to_jsonb(new);
  old_row jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  key text;
begin
  if not public.ap_is_client_role() then
    return new;
  end if;

  if lower(coalesce(new_row ->> 'role', '')) = 'admin' then
    raise exception 'profiles.role cannot be set to admin by clients'
      using errcode = '42501';
  end if;

  foreach key in array array['plan', 'subscription_plan', 'email']
  loop
    if (new_row -> key) is distinct from (old_row -> key) then
      raise exception 'profiles.% is server-managed', key
        using errcode = '42501';
    end if;
  end loop;

  foreach key in array array[
    'is_admin', 'plan', 'subscription_plan', 'subscription_expires_at',
    'free_beat_bonus'
  ]
  loop
    if ((new_row -> 'metadata') -> key) is distinct from
       ((old_row -> 'metadata') -> key) then
      raise exception 'profiles.metadata.% is server-managed', key
        using errcode = '42501';
    end if;
  end loop;

  return new;
end;
$$;

drop trigger if exists ap_guard_profile_privileged on public.profiles;
create trigger ap_guard_profile_privileged
  before insert or update on public.profiles
  for each row execute function public.ap_guard_profile_privileged();

-- ---------------------------------------------------------------------------
-- projects: entitlement/payment metadata keys are server-managed.
-- Ordinary metadata (cover_url, beat_studio, production_direction, …) and
-- unchanged privileged keys (merged back by PATCH) still pass.
-- ---------------------------------------------------------------------------
create or replace function public.ap_guard_project_metadata()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  new_meta jsonb := coalesce(to_jsonb(new) -> 'metadata', '{}'::jsonb);
  old_meta jsonb := case
    when tg_op = 'UPDATE' then coalesce(to_jsonb(old) -> 'metadata', '{}'::jsonb)
    else '{}'::jsonb
  end;
  key text;
begin
  if not public.ap_is_client_role() then
    return new;
  end if;

  foreach key in array array[
    'download_unlocked', 'download_unlocked_at', 'download_plan',
    'session_paid', 'beat_download_unlocked', 'beat_download_unlocked_at',
    'beat_download_plan', 'beat_paid_with_credits', 'beat_unlock_granted',
    'beat_unlock_granted_at', 'credit_pack_purchased', 'credits_song_path',
    'paid_at', 'payment_reference', 'paystack_paid_at', 'paystack_reference',
    'paystack_amount_usd', 'amount_usd', 'whop_pending', 'whop_payment_id',
    'subscription_plan', 'subscription_expires_at', 'plan', 'active_beat_id'
  ]
  loop
    if (new_meta -> key) is distinct from (old_meta -> key) then
      raise exception 'projects.metadata.% is server-managed', key
        using errcode = '42501';
    end if;
  end loop;

  return new;
end;
$$;

drop trigger if exists ap_guard_project_metadata on public.projects;
create trigger ap_guard_project_metadata
  before insert or update on public.projects
  for each row execute function public.ap_guard_project_metadata();

-- ---------------------------------------------------------------------------
-- jobs: clients may create/update ordinary analyze jobs (server routes use
-- the user client), but may not delete job rows (quota reset), forge a
-- credit_charge (credit minting), or repoint a job at another project/type.
-- Project deletion cleanup runs as service role and cascades still work.
-- ---------------------------------------------------------------------------
create or replace function public.ap_guard_jobs()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.ap_is_client_role() then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    raise exception 'jobs cannot be deleted by clients'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.input_data, '{}'::jsonb) ? 'credit_charge' then
      raise exception 'jobs.input_data.credit_charge is server-managed'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.project_id is distinct from old.project_id
     or new.type is distinct from old.type then
    raise exception 'jobs.project_id/type are server-managed'
      using errcode = '42501';
  end if;
  if (coalesce(new.input_data, '{}'::jsonb) -> 'credit_charge') is distinct from
     (coalesce(old.input_data, '{}'::jsonb) -> 'credit_charge') then
    raise exception 'jobs.input_data.credit_charge is server-managed'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists ap_guard_jobs on public.jobs;
create trigger ap_guard_jobs
  before insert or update or delete on public.jobs
  for each row execute function public.ap_guard_jobs();

-- ---------------------------------------------------------------------------
-- music_generation_jobs / try_it_sessions: written only by the service role
-- in code. Replace FOR ALL own-row policies with select-only so clients
-- cannot delete completed rows to reset quotas or tamper with status.
-- ---------------------------------------------------------------------------
drop policy if exists "music_gen_jobs_owner" on public.music_generation_jobs;
drop policy if exists "music_gen_jobs_select_own" on public.music_generation_jobs;
create policy "music_gen_jobs_select_own" on public.music_generation_jobs
  for select using (user_id = auth.uid());

drop policy if exists "try_it_own_rows" on public.try_it_sessions;
drop policy if exists "try_it_select_own" on public.try_it_sessions;
create policy "try_it_select_own" on public.try_it_sessions
  for select using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Sessions: membership is created by the service role after invite
-- validation only. Remove the self-insert policy that let anyone who knew a
-- session UUID join as owner.
-- ---------------------------------------------------------------------------
drop policy if exists "ap_session_members_insert_self_or_owner"
  on public.ap_session_members;

-- Members may update presence on their own row, but not role/session/user.
create or replace function public.ap_guard_session_member()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.ap_is_client_role() then
    return new;
  end if;
  if new.role is distinct from old.role
     or new.session_id is distinct from old.session_id
     or new.user_id is distinct from old.user_id
     or new.joined_at is distinct from old.joined_at then
    raise exception 'session membership role/identity is server-managed'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists ap_guard_session_member on public.ap_session_members;
create trigger ap_guard_session_member
  before update on public.ap_session_members
  for each row execute function public.ap_guard_session_member();

-- Session row: owner/producer may update transport/name/status, but may not
-- repoint the session at another project or creator.
create or replace function public.ap_guard_session()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.ap_is_client_role() then
    return new;
  end if;
  if new.project_id is distinct from old.project_id
     or new.created_by is distinct from old.created_by then
    raise exception 'ap_sessions.project_id/created_by are server-managed'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists ap_guard_session on public.ap_sessions;
create trigger ap_guard_session
  before update on public.ap_sessions
  for each row execute function public.ap_guard_session();

-- Messages: clients send only their own user messages; system messages are
-- service-role only.
drop policy if exists "ap_session_messages_insert" on public.ap_session_messages;
create policy "ap_session_messages_insert" on public.ap_session_messages
  for insert with check (
    public.is_ap_session_member(session_id)
    and user_id = auth.uid()
    and kind = 'user'
  );

-- Events: actor must be the caller (no forged audit rows).
drop policy if exists "ap_session_events_insert_member" on public.ap_session_events;
create policy "ap_session_events_insert_member" on public.ap_session_events
  for insert with check (
    actor_id = auth.uid()
    and (
      public.is_ap_session_member(session_id)
      or exists (
        select 1 from public.ap_sessions s
        where s.id = session_id and s.created_by = auth.uid()
      )
    )
  );

-- Contributions: project must be the session's project.
drop policy if exists "ap_session_contributions_insert" on public.ap_session_contributions;
create policy "ap_session_contributions_insert" on public.ap_session_contributions
  for insert with check (
    public.is_ap_session_member(session_id)
    and contributor_id = auth.uid()
    and exists (
      select 1 from public.ap_sessions s
      where s.id = session_id and s.project_id = project_id
    )
  );

-- Invites: creator must be the caller, and invites cannot grant owner.
drop policy if exists "ap_session_invites_insert" on public.ap_session_invites;
create policy "ap_session_invites_insert" on public.ap_session_invites
  for insert with check (
    created_by = auth.uid()
    and role <> 'owner'
    and (
      public.ap_session_role_of(session_id) in ('owner', 'producer')
      or exists (
        select 1 from public.ap_sessions s
        where s.id = session_id and s.created_by = auth.uid()
      )
    )
  );
