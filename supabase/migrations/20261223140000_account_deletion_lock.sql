-- Durable account-deletion lock.
-- A service-side timestamp freezes authenticated writes while account cleanup is pending.

create table if not exists public.account_deletion_locks (
  user_id uuid primary key references auth.users(id) on delete cascade,
  requested_at timestamptz not null default now()
);

alter table public.account_deletion_locks enable row level security;
revoke all on table public.account_deletion_locks from public, anon, authenticated;
grant all on table public.account_deletion_locks to service_role;

create or replace function private.account_can_write(p_user_id uuid)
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

  -- Every authenticated write takes this same per-account lock. Deletion
  -- start takes it before installing the durable lock, so in-flight writes
  -- finish first and later writes observe the deletion lock.
  select p.id into v_profile_id
  from public.profiles p
  where p.id = p_user_id
  for update;

  if v_profile_id is null then
    return false;
  end if;

  return not exists (
    select 1
    from public.account_deletion_locks l
    where l.user_id = p_user_id
  );
end;
$$;

revoke all on function private.account_can_write(uuid) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.account_can_write(uuid) to authenticated;

-- Restrictive write policies preserve reads so a locked user can sign in,
-- load their account shell, and return to the deletion recovery screen.
do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'profiles',
    'rooms',
    'posts',
    'comments',
    'likes',
    'bookmarks',
    'follows',
    'media_objects',
    'storage_connections',
    'notifications',
    'post_unlocks',
    'boost_contributions'
  ]
  loop
    execute format('alter table public.%I enable row level security', table_name);

    execute format('drop policy if exists %I on public.%I',
      'Block account inserts during deletion', table_name);
    execute format('drop policy if exists %I on public.%I',
      'Block account updates during deletion', table_name);
    execute format('drop policy if exists %I on public.%I',
      'Block account deletes during deletion', table_name);
    execute format('drop policy if exists %I on public.%I',
      'Block account access during deletion', table_name);

    execute format(
      'create policy %I on public.%I as restrictive for insert to authenticated with check (private.account_can_write((select auth.uid())))',
      'Block account inserts during deletion', table_name
    );
    execute format(
      'create policy %I on public.%I as restrictive for update to authenticated using (private.account_can_write((select auth.uid()))) with check (private.account_can_write((select auth.uid())))',
      'Block account updates during deletion', table_name
    );
    execute format(
      'create policy %I on public.%I as restrictive for delete to authenticated using (private.account_can_write((select auth.uid())))',
      'Block account deletes during deletion', table_name
    );
  end loop;
end
$$;

-- Preserve Storage reads while preventing new uploads, object replacement,
-- and client-side deletion for a locked account.
drop policy if exists "Block Storage access during account deletion" on storage.objects;
drop policy if exists "Block Storage inserts during account deletion" on storage.objects;
drop policy if exists "Block Storage updates during account deletion" on storage.objects;
drop policy if exists "Block Storage deletes during account deletion" on storage.objects;

create policy "Block Storage inserts during account deletion"
on storage.objects as restrictive for insert to authenticated
with check (private.account_can_write((select auth.uid())));

create policy "Block Storage updates during account deletion"
on storage.objects as restrictive for update to authenticated
using (private.account_can_write((select auth.uid())))
with check (private.account_can_write((select auth.uid())));

create policy "Block Storage deletes during account deletion"
on storage.objects as restrictive for delete to authenticated
using (private.account_can_write((select auth.uid())));

-- boost_post_impl is SECURITY DEFINER and bypasses RLS, so it must enforce the
-- same lock explicitly before creating a contribution or unlocking a post.
create or replace function private.boost_post_impl(p_post_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path to ''
set row_security to 'off'
as $function$
declare
  actor uuid := auth.uid();
  post_owner uuid;
  post_status text;
  existing public.boost_contributions%rowtype;
  result_total integer;
  result_threshold integer;
  result_unlocked timestamptz;
  owner_total bigint;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.account_can_write(actor) then
    raise exception 'Account deletion is in progress' using errcode='42501';
  end if;
  if p_idempotency_key is null
     or p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'A valid unique boost request ID is required' using errcode='22023';
  end if;

  select p.owner_id,p.status into post_owner,post_status
  from public.posts p where p.id=p_post_id for update;

  if post_owner is null or post_status <> 'published' then
    raise exception 'Post not found' using errcode='P0002';
  end if;

  if actor = post_owner then
    raise exception 'You cannot boost your own post' using errcode='42501';
  end if;

  insert into public.boost_contributions(
    post_id,contributor_id,units,source,idempotency_key,status,confirmed_at
  )
  values(p_post_id,actor,1,'in_app',p_idempotency_key,'confirmed',now())
  on conflict(idempotency_key) do nothing;

  if not found then
    select * into existing from public.boost_contributions
    where idempotency_key=p_idempotency_key;
    if existing.contributor_id is distinct from actor
       or existing.post_id is distinct from p_post_id then
      raise exception 'Boost request ID has already been used' using errcode='23505';
    end if;
  end if;

  select p.boost_total,p.boost_threshold,p.image_unlocked_at
    into result_total,result_threshold,result_unlocked
  from public.posts p where p.id=p_post_id;

  select coalesce(t.total_boosts,0) into owner_total
  from private.account_boost_totals t where t.owner_id=post_owner;
  owner_total := coalesce(owner_total,0);

  return jsonb_build_object(
    'post_id',p_post_id,
    'boost_total',result_total,
    'boost_threshold',result_threshold,
    'image_unlocked_at',result_unlocked,
    'owner_boosts_received',owner_total,
    'unlocked',result_unlocked is not null
  );
end;
$function$;

revoke all on function private.boost_post_impl(uuid, text) from public, anon;
grant execute on function private.boost_post_impl(uuid, text) to authenticated;

-- Expose follow-request mutations only after the deletion-lock helper exists.
grant execute on function public.request_follow(uuid) to authenticated;
grant execute on function public.respond_follow_request(uuid, boolean) to authenticated;
grant execute on function public.cancel_follow_request(uuid) to authenticated;
