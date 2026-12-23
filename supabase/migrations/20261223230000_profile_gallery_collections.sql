-- Owner-managed profile gallery collections.
-- Staged only. Depends on private.can_view_profile(uuid) from the private-account migration.
-- Collections organize existing published photo posts; they are not shared spaces.

create table if not exists public.profile_collections (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  description text not null default '' check (char_length(description) <= 160),
  cover_post_id uuid references public.posts(id) on delete set null,
  position smallint not null check (position between 1 and 12),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profile_collections_unique_position unique (profile_id, position)
    deferrable initially deferred
);

create unique index if not exists profile_collections_unique_name
  on public.profile_collections (profile_id, lower(name));
create index if not exists profile_collections_profile_order
  on public.profile_collections (profile_id, position, created_at);

create table if not exists public.profile_collection_posts (
  collection_id uuid not null references public.profile_collections(id) on delete cascade,
  post_id uuid not null references public.posts(id) on delete cascade,
  position smallint not null check (position between 1 and 50),
  created_at timestamptz not null default now(),
  primary key (collection_id, post_id),
  constraint profile_collection_posts_unique_position unique (collection_id, position)
    deferrable initially deferred
);

create index if not exists profile_collection_posts_collection_order
  on public.profile_collection_posts (collection_id, position);

alter table public.profile_collections enable row level security;
alter table public.profile_collection_posts enable row level security;
grant select on public.profile_collections, public.profile_collection_posts to anon, authenticated;
revoke insert, update, delete on public.profile_collections, public.profile_collection_posts from anon, authenticated;

drop policy if exists "Profile collections follow profile visibility" on public.profile_collections;
create policy "Profile collections follow profile visibility"
  on public.profile_collections for select to anon, authenticated
  using ((select private.can_view_profile(profile_id)));

drop policy if exists "Collection posts follow profile visibility" on public.profile_collection_posts;
create policy "Collection posts follow profile visibility"
  on public.profile_collection_posts for select to anon, authenticated
  using (exists (
    select 1 from public.profile_collections c
    where c.id = collection_id and (select private.can_view_profile(c.profile_id))
  ));

create or replace function public.create_profile_collection(p_name text, p_description text default '')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_name text := btrim(coalesce(p_name, ''));
  v_id uuid;
  v_position integer;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 40 then raise exception 'Collection names must be 1–40 characters'; end if;
  if char_length(coalesce(p_description, '')) > 160 then raise exception 'Descriptions can contain up to 160 characters'; end if;

  perform 1 from public.profiles where id = v_user_id for update;
  if not found then raise exception 'Profile not found'; end if;
  select coalesce(max(position), 0) + 1 into v_position
  from public.profile_collections where profile_id = v_user_id;
  if v_position > 12 then raise exception 'You can create up to 12 collections'; end if;

  insert into public.profile_collections(profile_id, name, description, position)
  values (v_user_id, v_name, coalesce(p_description, ''), v_position)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.update_profile_collection(p_collection_id uuid, p_name text, p_description text default '')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 40 then raise exception 'Collection names must be 1–40 characters'; end if;
  if char_length(coalesce(p_description, '')) > 160 then raise exception 'Descriptions can contain up to 160 characters'; end if;
  update public.profile_collections
  set name = v_name, description = coalesce(p_description, ''), updated_at = now()
  where id = p_collection_id and profile_id = v_user_id;
  return found;
end;
$$;

create or replace function public.delete_profile_collection(p_collection_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_profile_id uuid;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id = v_user_id for update;
  select profile_id into v_profile_id from public.profile_collections where id = p_collection_id for update;
  if v_profile_id is distinct from v_user_id then raise exception 'Collection not found or not owned by you' using errcode = '42501'; end if;
  delete from public.profile_collections where id = p_collection_id and profile_id = v_user_id;
  update public.profile_collections c set position = ranked.new_position, updated_at = now()
  from (
    select id, row_number() over (order by position, created_at, id)::smallint as new_position
    from public.profile_collections where profile_id = v_user_id
  ) ranked where c.id = ranked.id;
  return true;
end;
$$;

create or replace function public.add_profile_collection_posts(p_collection_id uuid, p_post_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_collection public.profile_collections%rowtype;
  v_new_count integer;
  v_existing_count integer;
  v_inserted integer;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if p_post_ids is null or cardinality(p_post_ids) < 1 or cardinality(p_post_ids) > 50 then
    raise exception 'Choose between one and 50 moments';
  end if;
  if (select count(distinct x.post_id) from unnest(p_post_ids) x(post_id)) <> cardinality(p_post_ids) then
    raise exception 'A moment cannot be selected more than once';
  end if;

  select * into v_collection from public.profile_collections
  where id = p_collection_id and profile_id = v_user_id for update;
  if not found then raise exception 'Collection not found or not owned by you' using errcode = '42501'; end if;

  if exists (
    select 1 from unnest(p_post_ids) requested(post_id)
    where not exists (
      select 1 from public.posts p
      where p.id = requested.post_id and p.owner_id = v_user_id and p.status = 'published'
    )
  ) then raise exception 'Only your own published moments can be added'; end if;

  -- Compact positions first because a post may have been deleted and cascaded out.
  set constraints all deferred;
  update public.profile_collection_posts cp set position = ranked.new_position
  from (
    select post_id, row_number() over (order by position, created_at, post_id)::smallint as new_position
    from public.profile_collection_posts where collection_id = p_collection_id
  ) ranked
  where cp.collection_id = p_collection_id and cp.post_id = ranked.post_id;

  select count(*) into v_existing_count from public.profile_collection_posts where collection_id = p_collection_id;
  select count(*) into v_new_count from unnest(p_post_ids) requested(post_id)
  where not exists (select 1 from public.profile_collection_posts cp where cp.collection_id = p_collection_id and cp.post_id = requested.post_id);
  if v_existing_count + v_new_count > 50 then raise exception 'A collection can contain up to 50 moments'; end if;

  insert into public.profile_collection_posts(collection_id, post_id, position)
  select p_collection_id, additions.post_id,
    (v_existing_count + row_number() over (order by additions.ordinality))::smallint
  from unnest(p_post_ids) with ordinality additions(post_id, ordinality)
  where not exists (
    select 1 from public.profile_collection_posts cp
    where cp.collection_id = p_collection_id and cp.post_id = additions.post_id
  )
  order by additions.ordinality
  on conflict (collection_id, post_id) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;

create or replace function public.remove_profile_collection_post(p_collection_id uuid, p_post_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  perform 1 from public.profile_collections where id = p_collection_id and profile_id = v_user_id for update;
  if not found then raise exception 'Collection not found or not owned by you' using errcode = '42501'; end if;
  delete from public.profile_collection_posts where collection_id = p_collection_id and post_id = p_post_id;
  if not found then return false; end if;

  update public.profile_collections set cover_post_id = (
    select post_id from public.profile_collection_posts where collection_id = p_collection_id order by position limit 1
  ), updated_at = now()
  where id = p_collection_id and cover_post_id = p_post_id;

  update public.profile_collection_posts cp set position = ranked.new_position
  from (
    select post_id, row_number() over (order by position, created_at, post_id)::smallint as new_position
    from public.profile_collection_posts where collection_id = p_collection_id
  ) ranked
  where cp.collection_id = p_collection_id and cp.post_id = ranked.post_id;
  return true;
end;
$$;

create or replace function public.set_profile_collection_cover(p_collection_id uuid, p_post_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  update public.profile_collections c set cover_post_id = p_post_id, updated_at = now()
  where c.id = p_collection_id and c.profile_id = v_user_id
    and exists (select 1 from public.profile_collection_posts cp where cp.collection_id = c.id and cp.post_id = p_post_id);
  if not found then raise exception 'Choose a moment already in this collection'; end if;
  return true;
end;
$$;

create or replace function public.reorder_profile_collections(p_collection_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_user_id uuid := (select auth.uid()); v_count integer;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if p_collection_ids is null or cardinality(p_collection_ids) < 1 or cardinality(p_collection_ids) > 12 then
    raise exception 'Choose your existing collections to reorder';
  end if;
  if (select count(distinct x.id) from unnest(p_collection_ids) x(id)) <> cardinality(p_collection_ids) then
    raise exception 'A collection cannot appear more than once';
  end if;
  perform 1 from public.profiles where id = v_user_id for update;
  select count(*) into v_count from public.profile_collections where profile_id = v_user_id;
  if v_count <> cardinality(p_collection_ids) or exists (
    select 1 from unnest(p_collection_ids) requested(id)
    where not exists (select 1 from public.profile_collections c where c.id = requested.id and c.profile_id = v_user_id)
  ) then raise exception 'Collections changed. Refresh and try again'; end if;
  set constraints all deferred;
  update public.profile_collections c set position = ranked.new_position, updated_at = now()
  from (select id, ordinality::smallint as new_position from unnest(p_collection_ids) with ordinality x(id, ordinality)) ranked
  where c.id = ranked.id and c.profile_id = v_user_id;
  return v_count;
end;
$$;

create or replace function public.reorder_profile_collection_posts(p_collection_id uuid, p_post_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_user_id uuid := (select auth.uid()); v_count integer;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if p_post_ids is null or cardinality(p_post_ids) < 1 or cardinality(p_post_ids) > 50 then
    raise exception 'Choose the collection moments to reorder';
  end if;
  if (select count(distinct x.id) from unnest(p_post_ids) x(id)) <> cardinality(p_post_ids) then
    raise exception 'A moment cannot appear more than once';
  end if;
  perform 1 from public.profile_collections where id = p_collection_id and profile_id = v_user_id for update;
  if not found then raise exception 'Collection not found or not owned by you' using errcode = '42501'; end if;
  select count(*) into v_count from public.profile_collection_posts where collection_id = p_collection_id;
  if v_count <> cardinality(p_post_ids) or exists (
    select 1 from unnest(p_post_ids) requested(id)
    where not exists (select 1 from public.profile_collection_posts cp where cp.collection_id = p_collection_id and cp.post_id = requested.id)
  ) then raise exception 'Collection contents changed. Refresh and try again'; end if;
  set constraints all deferred;
  update public.profile_collection_posts cp set position = ranked.new_position
  from (select id, ordinality::smallint as new_position from unnest(p_post_ids) with ordinality x(id, ordinality)) ranked
  where cp.collection_id = p_collection_id and cp.post_id = ranked.id;
  return v_count;
end;
$$;

revoke all on function public.create_profile_collection(text,text) from public, anon;
revoke all on function public.update_profile_collection(uuid,text,text) from public, anon;
revoke all on function public.delete_profile_collection(uuid) from public, anon;
revoke all on function public.add_profile_collection_posts(uuid,uuid[]) from public, anon;
revoke all on function public.remove_profile_collection_post(uuid,uuid) from public, anon;
revoke all on function public.set_profile_collection_cover(uuid,uuid) from public, anon;
revoke all on function public.reorder_profile_collections(uuid[]) from public, anon;
revoke all on function public.reorder_profile_collection_posts(uuid,uuid[]) from public, anon;
grant execute on function public.create_profile_collection(text,text) to authenticated;
grant execute on function public.update_profile_collection(uuid,text,text) to authenticated;
grant execute on function public.delete_profile_collection(uuid) to authenticated;
grant execute on function public.add_profile_collection_posts(uuid,uuid[]) to authenticated;
grant execute on function public.remove_profile_collection_post(uuid,uuid) to authenticated;
grant execute on function public.set_profile_collection_cover(uuid,uuid) to authenticated;
grant execute on function public.reorder_profile_collections(uuid[]) to authenticated;
grant execute on function public.reorder_profile_collection_posts(uuid,uuid[]) to authenticated;
