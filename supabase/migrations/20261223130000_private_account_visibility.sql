-- Private account visibility and approval-based follow requests.
-- Staged only: apply this migration before deploying the matching React changes.

alter table public.profiles
  add column if not exists is_private boolean not null default false;

create table if not exists public.follow_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint follow_requests_not_self check (requester_id <> recipient_id)
);

create unique index if not exists follow_requests_one_pending_pair
  on public.follow_requests (requester_id, recipient_id)
  where status = 'pending';
create index if not exists follow_requests_recipient_pending
  on public.follow_requests (recipient_id, created_at desc)
  where status = 'pending';
create index if not exists follow_requests_requester_pending
  on public.follow_requests (requester_id, recipient_id)
  where status = 'pending';

alter table public.follow_requests enable row level security;
revoke all on table public.follow_requests from public, anon, authenticated;
grant select on public.follow_requests to authenticated;

drop policy if exists "Users view own follow requests" on public.follow_requests;
create policy "Users view own follow requests"
  on public.follow_requests for select to authenticated
  using (requester_id = (select auth.uid()) or recipient_id = (select auth.uid()));

create or replace function private.can_view_profile(p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $function$
  select exists (
    select 1
    from public.profiles p
    where p.id = p_owner_id
      and (
        p.is_private is false
        or p.id = (select auth.uid())
        or exists (
          select 1
          from public.follows f
          where f.follower_id = (select auth.uid())
            and f.followed_id = p.id
        )
      )
  );
$function$;

revoke all on function private.can_view_profile(uuid) from public;
-- The existing boost implementation is SECURITY DEFINER; close its legacy
-- PUBLIC/anon execute path before granting anon schema USAGE.
revoke all on function private.boost_post_impl(uuid, text) from public, anon;
grant execute on function private.boost_post_impl(uuid, text) to authenticated;
grant usage on schema private to anon, authenticated;

grant execute on function private.can_view_profile(uuid) to anon, authenticated;

-- Profile rows themselves must follow the same audience boundary as their content.
drop policy if exists "Profiles are publicly readable" on public.profiles;
create policy "Profiles visible to profile audience"
  on public.profiles for select to anon, authenticated
  using ((select private.can_view_profile(id)));

-- Private accounts cannot be followed by inserting directly into follows.
drop policy if exists "Users follow others" on public.follows;
create policy "Users follow public profiles"
  on public.follows for insert to authenticated
  with check (
    follower_id = (select auth.uid())
    and exists (
      select 1 from public.profiles p
      where p.id = followed_id and p.is_private is false
    )
  );

-- Hide private-account relationships from non-approved viewers.
drop policy if exists "Follows are publicly readable" on public.follows;
create policy "Follows visible to profile audience"
  on public.follows for select to anon, authenticated
  using (
    follower_id = (select auth.uid())
    or followed_id = (select auth.uid())
    or (
      (select private.can_view_profile(follower_id))
      and (select private.can_view_profile(followed_id))
    )
  );

-- Published post metadata is visible only to the owner or the account's audience.
drop policy if exists "Published posts are globally visible" on public.posts;
create policy "Published posts are visible to account audience"
  on public.posts for select to anon, authenticated
  using (
    owner_id = (select auth.uid())
    or (
      status = 'published'
      and (select private.can_view_profile(owner_id))
    )
  );

-- The feed view must execute with the caller's privileges so posts/profiles RLS applies.
-- Aggregate profile totals follow the same private-account audience boundary.
create or replace view public.profile_boost_totals
with (security_invoker = true)
as
select
  pr.id as owner_id,
  coalesce(t.total_boosts, 0::bigint) as total_boosts
from public.profiles pr
left join private.account_boost_totals t on t.owner_id = pr.id
where (select private.can_view_profile(pr.id));

grant select on private.account_boost_totals to anon;

drop policy if exists "Anonymous users read public profile boost totals" on private.account_boost_totals;
create policy "Anonymous users read public profile boost totals"
  on private.account_boost_totals for select to anon
  using ((select private.can_view_profile(owner_id)));

grant select on public.profile_boost_totals to anon, authenticated;

create or replace view public.post_feed
with (security_invoker = true)
as
select
  p.id,
  p.room_id,
  p.owner_id,
  p.media_id,
  p.caption,
  p.visibility,
  p.boost_threshold,
  p.boost_total,
  p.status,
  p.created_at,
  p.published_at,
  pr.username,
  pr.display_name,
  pr.avatar_url,
  (select count(*) from public.likes l where l.post_id = p.id) as like_count,
  (select count(*) from public.comments c where c.post_id = p.id) as comment_count,
  coalesce(bt.total_boosts, 0::bigint) as owner_boosts_received,
  p.image_unlocked_at
from public.posts p
join public.profiles pr on pr.id = p.owner_id
left join public.profile_boost_totals bt on bt.owner_id = p.owner_id
where p.status = 'published';

-- Signed media URLs are issued only to the owner or an approved audience member.
-- Locked media still requires the existing unlock condition.
create or replace function private.can_read_media_object(p_media_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $function$
  select exists (
    select 1
    from public.media_objects m
    where m.id = p_media_id
      and (
        m.owner_id = (select auth.uid())
        or exists (
          select 1
          from public.posts p
          where p.media_id = m.id
            and p.status = 'published'
            and (select private.can_view_profile(p.owner_id))
            and (
              p.visibility = 'public'
              or p.image_unlocked_at is not null
              or exists (
                select 1 from public.post_unlocks u
                where u.post_id = p.id and u.user_id = (select auth.uid())
              )
            )
        )
      )
  );
$function$;

revoke all on function private.can_read_media_object(uuid) from public;
grant execute on function private.can_read_media_object(uuid) to anon, authenticated;
revoke all on function private.initialize_post_image_unlock() from public, anon;
grant execute on function private.initialize_post_image_unlock() to authenticated;

-- Request to follow a private account. Public accounts continue using the follows table.
create or replace function public.request_follow(p_target_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_private boolean;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if p_target_id is null or p_target_id = v_user_id then raise exception 'Invalid follow target'; end if;

  select p.is_private into v_private
  from public.profiles p where p.id = p_target_id;
  if not found then raise exception 'Account not found'; end if;
  if v_private is false then raise exception 'This account is public; follow it directly'; end if;

  if exists (
    select 1 from public.follows f
    where f.follower_id = v_user_id and f.followed_id = p_target_id
  ) then return 'already_following'; end if;

  insert into public.follow_requests (requester_id, recipient_id)
  values (v_user_id, p_target_id)
  on conflict (requester_id, recipient_id) where status = 'pending'
  do nothing;

  return 'requested';
end;
$function$;

create or replace function public.respond_follow_request(p_request_id uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request public.follow_requests%rowtype;
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;

  select * into v_request
  from public.follow_requests
  where id = p_request_id
  for update;

  if not found or v_request.recipient_id <> v_user_id then
    raise exception 'Follow request not found';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'Follow request is no longer pending';
  end if;

  if p_accept then
    insert into public.follows (follower_id, followed_id)
    values (v_request.requester_id, v_request.recipient_id)
    on conflict (follower_id, followed_id) do nothing;
    update public.follow_requests
      set status = 'accepted', updated_at = now()
      where id = p_request_id;
    return 'accepted';
  end if;

  update public.follow_requests
    set status = 'declined', updated_at = now()
    where id = p_request_id;
  return 'declined';
end;
$function$;

create or replace function public.cancel_follow_request(p_request_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_deleted integer;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  delete from public.follow_requests
  where id = p_request_id
    and requester_id = v_user_id
    and status = 'pending';
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$function$;

revoke all on function public.request_follow(uuid) from public, anon, authenticated;
revoke all on function public.respond_follow_request(uuid, boolean) from public, anon, authenticated;
revoke all on function public.cancel_follow_request(uuid) from public, anon, authenticated;
