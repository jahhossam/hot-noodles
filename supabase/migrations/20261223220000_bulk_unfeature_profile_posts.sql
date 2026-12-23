-- Remove multiple selected posts from a member's profile showcase atomically.
-- Posts themselves remain published and unchanged.
create or replace function public.unpin_profile_posts(p_post_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_removed integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;

  if p_post_ids is null
     or cardinality(p_post_ids) < 1
     or cardinality(p_post_ids) > 50 then
    raise exception 'Select between one and fifty featured moments';
  end if;

  if (select count(distinct requested.post_id)
      from unnest(p_post_ids) as requested(post_id)) <> cardinality(p_post_ids) then
    raise exception 'A moment cannot be selected more than once';
  end if;

  delete from public.profile_featured_posts
  where profile_id = v_user_id
    and post_id = any(p_post_ids);

  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

revoke all on function public.unpin_profile_posts(uuid[]) from public, anon;
grant execute on function public.unpin_profile_posts(uuid[]) to authenticated;


-- Apply a visibility change to a selected set of the caller's published posts.
-- Validation and updates run in one transaction; no partial bulk changes.
create or replace function public.set_profile_posts_visibility(
  p_post_ids uuid[],
  p_visibility text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_selected integer;
  v_updated integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;

  if p_visibility is null or p_visibility not in ('public', 'locked') then
    raise exception 'Visibility must be public or locked';
  end if;

  if p_post_ids is null
     or cardinality(p_post_ids) < 1
     or cardinality(p_post_ids) > 50 then
    raise exception 'Select between one and fifty moments';
  end if;

  if (select count(distinct requested.post_id)
      from unnest(p_post_ids) as requested(post_id)) <> cardinality(p_post_ids) then
    raise exception 'A moment cannot be selected more than once';
  end if;

  perform 1
  from public.posts
  where id = any(p_post_ids)
    and owner_id = v_user_id
    and status = 'published'
  order by id
  for update;

  select count(*) into v_selected
  from public.posts
  where id = any(p_post_ids)
    and owner_id = v_user_id
    and status = 'published';

  if v_selected <> cardinality(p_post_ids) then
    raise exception 'One or more selected moments are unavailable or not yours' using errcode = '42501';
  end if;

  if p_visibility = 'locked' and exists (
    select 1 from public.posts
    where id = any(p_post_ids)
      and owner_id = v_user_id
      and status = 'published'
      and coalesce(boost_threshold, 0) <= 0
  ) then
    raise exception 'Every selected moment needs a positive boost target before it can be locked';
  end if;

  update public.posts
  set visibility = p_visibility
  where id = any(p_post_ids)
    and owner_id = v_user_id
    and status = 'published';

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke all on function public.set_profile_posts_visibility(uuid[], text) from public, anon;
grant execute on function public.set_profile_posts_visibility(uuid[], text) to authenticated;
