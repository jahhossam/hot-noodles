-- Allow profile owners to reorder their existing featured moments safely.
-- Staged only; apply after 20261223200000_profile_featured_posts.sql.

create or replace function public.reorder_profile_featured_posts(p_post_ids uuid[])
returns table (post_id uuid, "position" smallint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_existing_count integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;

  if p_post_ids is null
     or cardinality(p_post_ids) < 1
     or cardinality(p_post_ids) > 3 then
    raise exception 'Choose between one and three featured moments';
  end if;

  if (select count(distinct requested.post_id)
      from unnest(p_post_ids) as requested(post_id)) <> cardinality(p_post_ids) then
    raise exception 'A featured moment cannot appear more than once';
  end if;

  perform 1 from public.profiles where id = v_user_id for update;
  if not found then
    raise exception 'Profile not found';
  end if;

  select count(*) into v_existing_count
  from public.profile_featured_posts
  where profile_id = v_user_id;

  if v_existing_count <> cardinality(p_post_ids)
     or exists (
       select 1
       from unnest(p_post_ids) as requested(post_id)
       where not exists (
         select 1 from public.profile_featured_posts current
         where current.profile_id = v_user_id
           and current.post_id = requested.post_id
       )
     ) then
    raise exception 'Featured moments changed. Refresh and try again';
  end if;

  delete from public.profile_featured_posts
  where profile_id = v_user_id;

  return query
  insert into public.profile_featured_posts(profile_id, post_id, "position")
  select v_user_id, requested.post_id, requested.ordinality::smallint
  from unnest(p_post_ids) with ordinality as requested(post_id, ordinality)
  returning profile_featured_posts.post_id, profile_featured_posts."position";
end;
$$;

revoke all on function public.reorder_profile_featured_posts(uuid[]) from public, anon;
grant execute on function public.reorder_profile_featured_posts(uuid[]) to authenticated;
