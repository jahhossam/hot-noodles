-- Hot-noodles coordinated media deletion.
-- Apply this SQL as a reviewed database migration before deploying the media-cleanup
-- Edge Function or enabling its frontend invocation.

alter table public.media_objects
  drop constraint if exists media_objects_status_check;

alter table public.media_objects
  add constraint media_objects_status_check
  check (status = any (array['uploading','ready','moving','missing','deleted','deleting']::text[]));

-- A lease prevents concurrent cleanup requests from owning the same deletion.
-- Expired leases can be reclaimed by a later request; the token fences stale workers.
alter table public.media_objects
  add column if not exists cleanup_lease_token uuid,
  add column if not exists cleanup_lease_expires_at timestamptz;

alter table public.media_objects
  drop constraint if exists media_objects_cleanup_lease_check;

alter table public.media_objects
  add constraint media_objects_cleanup_lease_check
  check (
    (status = 'deleting' and cleanup_lease_token is not null and cleanup_lease_expires_at is not null)
    or
    (status <> 'deleting' and cleanup_lease_token is null and cleanup_lease_expires_at is null)
  );

-- Owners may not claim the protected deleting state through the Data API.
drop policy if exists "Owners update media records" on public.media_objects;
create policy "Owners update media records"
on public.media_objects
for update
using (
  owner_id = (select auth.uid())
  and status <> 'deleting'
)
with check (
  owner_id = (select auth.uid())
  and status <> 'deleting'
  and cleanup_lease_token is null
  and cleanup_lease_expires_at is null
  and (
    (
      storage_provider = 'supabase'
      and storage_connection_id is null
      and bucket_name = 'private-media'
      and split_part(object_key, '/', 1) = (select auth.uid())::text
    )
    or exists (
      select 1
      from public.storage_connections c
      where c.id = media_objects.storage_connection_id
        and c.owner_id = (select auth.uid())
        and c.status = 'active'
        and c.provider = media_objects.storage_provider
    )
  )
);

drop policy if exists "Owners register media" on public.media_objects;
create policy "Owners register media"
on public.media_objects
for insert
with check (
  owner_id = (select auth.uid())
  and status <> 'deleting'
  and cleanup_lease_token is null
  and cleanup_lease_expires_at is null
  and (
    (
      storage_provider = 'supabase'
      and storage_connection_id is null
      and bucket_name = 'private-media'
      and split_part(object_key, '/', 1) = (select auth.uid())::text
    )
    or exists (
      select 1
      from public.storage_connections c
      where c.id = media_objects.storage_connection_id
        and c.owner_id = (select auth.uid())
        and c.status = 'active'
        and c.provider = media_objects.storage_provider
    )
  )
);

-- All media-record deletion must go through the coordinated server-side path.
drop policy if exists "Owners delete media records" on public.media_objects;

create or replace function private.guard_post_media_ready()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  media_status text;
begin
  if tg_op = 'UPDATE' and new.media_id is not distinct from old.media_id then
    return new;
  end if;

  -- FOR SHARE conflicts with the cleanup claim's FOR UPDATE lock. This makes
  -- media attachment and cleanup serialize instead of racing one another.
  select m.status
    into media_status
  from public.media_objects m
  where m.id = new.media_id
  for share;

  if not found or media_status <> 'ready' then
    raise exception 'Post media is unavailable for publishing'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_post_media_ready() from public, anon, authenticated;

drop trigger if exists posts_require_ready_media on public.posts;
create trigger posts_require_ready_media
before insert or update of media_id on public.posts
for each row
execute function private.guard_post_media_ready();

-- The RPC return shape includes the lease token, so drop the previous signature
-- before creating it; PostgreSQL cannot change a RETURNS TABLE shape in-place.
drop function if exists public.claim_media_for_deletion(uuid, uuid);

create function public.claim_media_for_deletion(
  p_media_id uuid,
  p_owner_id uuid
)
returns table (
  claimed boolean,
  reason text,
  bucket_name text,
  object_key text,
  storage_provider text,
  lease_token uuid,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  media_row public.media_objects%rowtype;
begin
  -- The row lock waits for in-flight post attachments. The following reference
  -- check runs as a separate SQL statement after the lock is acquired.
  select m.*
    into media_row
  from public.media_objects m
  where m.id = p_media_id
    and m.owner_id = p_owner_id
  for update;

  if not found then
    return query select false, 'not_found'::text, null::text, null::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;

  if media_row.storage_provider <> 'supabase' then
    return query select false, 'unsupported_provider'::text, null::text, null::text, media_row.storage_provider, null::uuid, null::timestamptz;
    return;
  end if;

  if media_row.status not in ('ready', 'deleting') then
    return query select false, 'not_ready'::text, null::text, null::text, media_row.storage_provider, null::uuid, null::timestamptz;
    return;
  end if;

  if exists (
    select 1
    from public.posts p
    where p.media_id = p_media_id
  ) then
    return query select false, 'still_referenced'::text, null::text, null::text, media_row.storage_provider, null::uuid, null::timestamptz;
    return;
  end if;

  if media_row.status = 'deleting'
     and media_row.cleanup_lease_expires_at > clock_timestamp() then
    return query select false, 'cleanup_in_progress'::text, null::text, null::text,
      media_row.storage_provider, null::uuid, media_row.cleanup_lease_expires_at;
    return;
  end if;

  -- Ten-minute lease: a later request may reclaim abandoned work after expiry.
  -- The fresh token prevents an expired worker from deleting the metadata row.
  update public.media_objects m
  set status = 'deleting',
      cleanup_lease_token = gen_random_uuid(),
      cleanup_lease_expires_at = clock_timestamp() + interval '10 minutes'
  where m.id = p_media_id
    and m.owner_id = p_owner_id
  returning m.* into media_row;

  return query select true, 'claimed'::text, media_row.bucket_name, media_row.object_key,
    media_row.storage_provider, media_row.cleanup_lease_token, media_row.cleanup_lease_expires_at;
end;
$$;

revoke all on function public.claim_media_for_deletion(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_media_for_deletion(uuid, uuid) to service_role;
