-- Profile showcase: up to three owner-selected published photo posts.
-- Staged only; do not apply until the privacy and profile foundations are reviewed/applied.
create table if not exists public.profile_featured_posts (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  post_id uuid not null references public.posts(id) on delete cascade,
  "position" smallint not null check ("position" between 1 and 3),
  created_at timestamptz not null default now(),
  primary key (profile_id, post_id),
  constraint profile_featured_posts_unique_position unique (profile_id, "position")
);

create index if not exists profile_featured_posts_profile_order
  on public.profile_featured_posts (profile_id, "position");

alter table public.profile_featured_posts enable row level security;
revoke all on table public.profile_featured_posts from public, anon, authenticated;
grant select on public.profile_featured_posts to anon, authenticated;

drop policy if exists "Featured posts follow profile visibility" on public.profile_featured_posts;
create policy "Featured posts follow profile visibility"
  on public.profile_featured_posts for select to anon, authenticated
  using ((select private.can_view_profile(profile_id)));

create or replace function public.pin_profile_post(p_post_id uuid)
returns table (post_id uuid, "position" smallint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_position smallint;
  v_owner_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;

  perform 1 from public.profiles where id = v_user_id for update;
  if not found then
    raise exception 'Profile not found';
  end if;

  select owner_id into v_owner_id
  from public.posts
  where id = p_post_id and status = 'published';

  if v_owner_id is distinct from v_user_id then
    raise exception 'Only your own published moments can be featured' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.profile_featured_posts f
    where f.profile_id = v_user_id and f.post_id = p_post_id
  ) then
    return query
      select f.post_id, f."position"
      from public.profile_featured_posts f
      where f.profile_id = v_user_id and f.post_id = p_post_id;
    return;
  end if;

  select candidate."position" into v_position
  from generate_series(1, 3) as candidate("position")
  where not exists (
    select 1 from public.profile_featured_posts f
    where f.profile_id = v_user_id and f."position" = candidate."position"
  )
  order by candidate."position"
  limit 1;

  if v_position is null then
    raise exception 'You can feature up to three moments. Unpin one first.';
  end if;

  insert into public.profile_featured_posts(profile_id, post_id, "position")
  values (v_user_id, p_post_id, v_position);

  return query select p_post_id, v_position;
end;
$$;

create or replace function public.unpin_profile_post(p_post_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;

  delete from public.profile_featured_posts
  where profile_id = v_user_id and post_id = p_post_id;

  return found;
end;
$$;

revoke all on function public.pin_profile_post(uuid) from public, anon;
revoke all on function public.unpin_profile_post(uuid) from public, anon;
grant execute on function public.pin_profile_post(uuid) to authenticated;
grant execute on function public.unpin_profile_post(uuid) to authenticated;
