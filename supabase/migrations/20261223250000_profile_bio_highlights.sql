-- Owner-managed short bio highlights, displayed on member profiles.
-- Staged only; visibility follows the profile's existing privacy boundary.

create table if not exists public.profile_bio_highlights (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  text text not null check (char_length(btrim(text)) between 1 and 60),
  position smallint not null check (position between 1 and 3),
  created_at timestamptz not null default now(),
  constraint profile_bio_highlights_unique_position unique (profile_id, position)
    deferrable initially deferred
);

create index if not exists profile_bio_highlights_profile_order
  on public.profile_bio_highlights(profile_id, position);

alter table public.profile_bio_highlights enable row level security;
grant select on public.profile_bio_highlights to anon, authenticated;
revoke insert, update, delete on public.profile_bio_highlights from anon, authenticated;

drop policy if exists "Bio highlights follow profile visibility" on public.profile_bio_highlights;
create policy "Bio highlights follow profile visibility"
  on public.profile_bio_highlights for select to anon, authenticated
  using ((select private.can_view_profile(profile_id)));

create or replace function public.replace_profile_bio_highlights(p_highlights jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_item jsonb;
  v_text text;
  v_position integer := 0;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if p_highlights is null or jsonb_typeof(p_highlights) <> 'array' then
    raise exception 'Highlights must be submitted as a list';
  end if;
  if jsonb_array_length(p_highlights) > 3 then raise exception 'You can add up to three highlights'; end if;

  perform 1 from public.profiles where id = v_user_id for update;
  if not found then raise exception 'Profile not found'; end if;

  delete from public.profile_bio_highlights where profile_id = v_user_id;
  for v_item in select value from jsonb_array_elements(p_highlights)
  loop
    v_text := btrim(coalesce(v_item->>'text', ''));
    if char_length(v_text) < 1 or char_length(v_text) > 60 then
      raise exception 'Each highlight must contain 1–60 characters';
    end if;
    v_position := v_position + 1;
    insert into public.profile_bio_highlights(profile_id, text, position)
    values (v_user_id, v_text, v_position);
  end loop;
  return v_position;
end;
$$;

revoke all on function public.replace_profile_bio_highlights(jsonb) from public, anon;
grant execute on function public.replace_profile_bio_highlights(jsonb) to authenticated;
