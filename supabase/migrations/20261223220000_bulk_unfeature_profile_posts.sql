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
