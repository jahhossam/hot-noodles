-- Serialize media upload-token issuance with account-deletion lock creation.
-- A reservation is created before asking Storage for a signed token. The token
-- is not returned to the caller until confirmation extends the reservation.
-- Both confirmation and deletion lock creation take the same profiles row lock.

create table if not exists private.media_upload_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  constraint media_upload_reservations_expiry_after_creation
    check (expires_at > created_at)
);

-- Defense in depth: this private table remains service-role-only, but RLS
-- protects it if schema usage or table grants change in the future.
alter table private.media_upload_reservations enable row level security;

create index if not exists media_upload_reservations_user_expiry_idx
  on private.media_upload_reservations (user_id, expires_at desc);

revoke all on table private.media_upload_reservations from public, anon, authenticated;
grant all on table private.media_upload_reservations to service_role;

-- Serialize destructive account-deletion attempts across tabs/devices. A lease
-- expires automatically if an Edge Function invocation terminates unexpectedly.
alter table public.account_deletion_locks
  add column if not exists attempt_token uuid,
  add column if not exists attempt_expires_at timestamptz;

alter table public.account_deletion_locks
  drop constraint if exists account_deletion_locks_attempt_lease_check;

alter table public.account_deletion_locks
  add constraint account_deletion_locks_attempt_lease_check
  check (
    (attempt_token is null and attempt_expires_at is null)
    or
    (attempt_token is not null and attempt_expires_at is not null)
  );

-- Direct profile-avatar uploads use the authenticated Storage API rather
-- than the signed TUS token endpoint. Lock the same profile row during Storage
-- RLS authorization so deletion start cannot pass an in-flight upload check.
create or replace function private.account_can_write_storage(p_user_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set row_security = off
as $$
declare
  v_profile_id uuid;
begin
  if p_user_id is null or p_user_id <> (select auth.uid()) then
    return false;
  end if;

  select p.id into v_profile_id
  from public.profiles p
  where p.id = p_user_id
  for update;

  if v_profile_id is null then
    return false;
  end if;

  return not exists (
    select 1 from public.account_deletion_locks l where l.user_id = p_user_id
  );
end;
$$;

revoke all on function private.account_can_write_storage(uuid) from public, anon;
grant execute on function private.account_can_write_storage(uuid) to authenticated;

drop policy if exists "Block Storage inserts during account deletion" on storage.objects;
drop policy if exists "Block Storage updates during account deletion" on storage.objects;
drop policy if exists "Block Storage deletes during account deletion" on storage.objects;

create policy "Block Storage inserts during account deletion"
on storage.objects as restrictive for insert to authenticated
with check (private.account_can_write_storage((select auth.uid())));

create policy "Block Storage updates during account deletion"
on storage.objects as restrictive for update to authenticated
using (private.account_can_write_storage((select auth.uid())))
with check (private.account_can_write_storage((select auth.uid())));

create policy "Block Storage deletes during account deletion"
on storage.objects as restrictive for delete to authenticated
using (private.account_can_write_storage((select auth.uid())));

-- Phase 1: reserve a short lease before creating a Storage signed upload token.
-- A five-minute unconfirmed lease expires if the Edge Function crashes.
create or replace function public.reserve_account_media_upload(p_user_id uuid)
returns table (reservation_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
declare
  v_profile_id uuid;
  v_created_at timestamptz := clock_timestamp();
  v_reservation_id uuid;
  v_expires_at timestamptz := v_created_at + interval '5 minutes';
begin
  if p_user_id is null then
    raise exception 'User ID is required' using errcode = '22023';
  end if;

  -- This row lock is the serialization point shared with deletion start and
  -- token confirmation. A missing profile fails closed.
  select p.id into v_profile_id
  from public.profiles p
  where p.id = p_user_id
  for update;

  if v_profile_id is null then
    raise exception 'Account profile not found' using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.account_deletion_locks l where l.user_id = p_user_id
  ) then
    raise exception 'Account deletion is in progress' using errcode = '55000';
  end if;

  delete from private.media_upload_reservations r
  where r.user_id = p_user_id and r.expires_at <= v_created_at;

  insert into private.media_upload_reservations as reservation (user_id, created_at, expires_at)
  values (p_user_id, v_created_at, v_expires_at)
  returning reservation.id, reservation.expires_at
  into v_reservation_id, v_expires_at;

  return query select v_reservation_id, v_expires_at;
end;
$$;

-- Phase 2: call only after Storage has created a signed token. If deletion
-- acquired the profile lock first, this fails and the token is never returned.
-- If confirmation wins first, the 26-hour expiry is visible to deletion start.
create or replace function public.confirm_account_media_upload(
  p_user_id uuid,
  p_reservation_id uuid
)
returns table (expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
declare
  v_profile_id uuid;
  v_expires_at timestamptz;
begin
  if p_user_id is null or p_reservation_id is null then
    raise exception 'User and reservation IDs are required' using errcode = '22023';
  end if;

  select p.id into v_profile_id
  from public.profiles p
  where p.id = p_user_id
  for update;

  if v_profile_id is null then
    raise exception 'Account profile not found' using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.account_deletion_locks l where l.user_id = p_user_id
  ) then
    raise exception 'Account deletion started before upload token confirmation' using errcode = '55000';
  end if;

  update private.media_upload_reservations r
  set expires_at = clock_timestamp() + interval '26 hours'
  where r.id = p_reservation_id
    and r.user_id = p_user_id
    and r.expires_at > clock_timestamp()
  returning r.expires_at into v_expires_at;

  if v_expires_at is null then
    raise exception 'Upload reservation expired or is invalid' using errcode = '22023';
  end if;

  return query select v_expires_at;
end;
$$;

-- Account deletion takes the same profile row lock before installing its
-- durable lock. The returned drain deadline covers legacy tokens (26h from
-- deletion request) and every confirmed reservation (26h from token issuance).
create or replace function public.begin_account_deletion(p_user_id uuid)
returns table (
  requested_at timestamptz,
  drain_until timestamptz,
  attempt_token uuid,
  attempt_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
declare
  v_profile_id uuid;
  v_requested_at timestamptz;
  v_latest_reservation_expiry timestamptz;
  v_drain_until timestamptz;
  v_attempt_token uuid;
  v_attempt_expires_at timestamptz;
begin
  if p_user_id is null then
    raise exception 'User ID is required' using errcode = '22023';
  end if;

  select p.id into v_profile_id
  from public.profiles p
  where p.id = p_user_id
  for update;

  if v_profile_id is null then
    raise exception 'Account profile not found' using errcode = 'P0002';
  end if;

  select l.requested_at into v_requested_at
  from public.account_deletion_locks l
  where l.user_id = p_user_id;

  -- Reject unsupported external storage before freezing a new account.
  -- The profile row lock serializes this preflight with every authenticated
  -- write to storage_connections and media_objects. Existing deletion locks
  -- are allowed through so an interrupted request can still recover/reconcile.
  if v_requested_at is null then
    if exists (
      select 1 from public.storage_connections sc
      where sc.owner_id = p_user_id
    ) or exists (
      select 1 from public.media_objects mo
      where mo.owner_id = p_user_id
        and (
          mo.storage_provider is distinct from 'supabase'
          or mo.bucket_name is distinct from 'private-media'
          or mo.object_key is null
          or left(mo.object_key, length(p_user_id::text) + 1) <> p_user_id::text || '/'
          or position('..' in mo.object_key) > 0
        )
    ) then
      raise exception 'Account uses an external media storage provider that cannot currently be deleted automatically'
        using errcode = '0A000';
    end if;

    insert into public.account_deletion_locks (user_id, requested_at)
    values (p_user_id, clock_timestamp())
    on conflict (user_id) do nothing;

    select l.requested_at into v_requested_at
    from public.account_deletion_locks l
    where l.user_id = p_user_id;
  end if;

  select max(r.expires_at) into v_latest_reservation_expiry
  from private.media_upload_reservations r
  where r.user_id = p_user_id
    and r.expires_at > clock_timestamp();

  v_drain_until := greatest(
    v_requested_at + interval '26 hours',
    coalesce(v_latest_reservation_expiry, v_requested_at)
  );

  -- Once the upload drain has elapsed, claim a bounded processing lease.
  -- A concurrent request receives no token while another worker's lease is active.
  if v_drain_until <= clock_timestamp() then
    update public.account_deletion_locks l
    set attempt_token = gen_random_uuid(),
        attempt_expires_at = clock_timestamp() + interval '15 minutes'
    where l.user_id = p_user_id
      and (
        l.attempt_token is null
        or l.attempt_expires_at <= clock_timestamp()
      )
    returning l.attempt_token, l.attempt_expires_at
      into v_attempt_token, v_attempt_expires_at;

    if v_attempt_token is null then
      select l.attempt_expires_at
        into v_attempt_expires_at
      from public.account_deletion_locks l
      where l.user_id = p_user_id;
    end if;
  end if;

  delete from private.media_upload_reservations r
  where r.user_id = p_user_id
    and r.expires_at <= clock_timestamp();

  return query select v_requested_at, v_drain_until, v_attempt_token, v_attempt_expires_at;
end;
$$;

create or replace function public.renew_account_deletion_attempt(
  p_user_id uuid,
  p_attempt_token uuid
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
declare
  v_expires_at timestamptz;
begin
  if p_user_id is null or p_attempt_token is null then
    raise exception 'User and attempt token are required' using errcode = '22023';
  end if;

  update public.account_deletion_locks l
  set attempt_expires_at = clock_timestamp() + interval '15 minutes'
  where l.user_id = p_user_id
    and l.attempt_token = p_attempt_token
    and l.attempt_expires_at > clock_timestamp()
  returning l.attempt_expires_at into v_expires_at;

  if v_expires_at is null then
    raise exception 'Account-deletion processing lease was lost' using errcode = '55000';
  end if;

  return v_expires_at;
end;
$$;

revoke all on function public.renew_account_deletion_attempt(uuid, uuid) from public, anon, authenticated;
grant execute on function public.renew_account_deletion_attempt(uuid, uuid) to service_role;

revoke all on function public.reserve_account_media_upload(uuid) from public, anon, authenticated;
revoke all on function public.confirm_account_media_upload(uuid, uuid) from public, anon, authenticated;
revoke all on function public.begin_account_deletion(uuid) from public, anon, authenticated;

grant execute on function public.reserve_account_media_upload(uuid) to service_role;
grant execute on function public.confirm_account_media_upload(uuid, uuid) to service_role;
grant execute on function public.begin_account_deletion(uuid) to service_role;
