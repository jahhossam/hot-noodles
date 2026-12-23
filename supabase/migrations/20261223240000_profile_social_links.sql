-- Icon-only profile social links. Handles are stored, never arbitrary destination URLs.
-- Staged only; reads follow the same private-profile audience rule as profile content.

create table if not exists public.profile_social_links (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  service_key text not null check (service_key in ('instagram','tiktok','whatsapp','telegram','youtube','x','facebook','linkedin')),
  handle text not null,
  position smallint not null check (position between 1 and 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profile_social_links_unique_service unique (profile_id, service_key),
  constraint profile_social_links_unique_position unique (profile_id, position)
    deferrable initially deferred
);

create index if not exists profile_social_links_profile_order
  on public.profile_social_links(profile_id, position);

alter table public.profile_social_links enable row level security;
grant select on public.profile_social_links to anon, authenticated;
revoke insert, update, delete on public.profile_social_links from anon, authenticated;

drop policy if exists "Profile social links follow profile visibility" on public.profile_social_links;
create policy "Profile social links follow profile visibility"
  on public.profile_social_links for select to anon, authenticated
  using ((select private.can_view_profile(profile_id)));

create or replace function public.replace_profile_social_links(p_links jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_item jsonb;
  v_service text;
  v_handle text;
  v_position integer := 0;
  v_seen text[] := array[]::text[];
  v_count integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.account_can_write(v_user_id) then
    raise exception 'Account deletion is in progress' using errcode = '42501';
  end if;
  if p_links is null or jsonb_typeof(p_links) <> 'array' then
    raise exception 'Social links must be submitted as a list';
  end if;
  if jsonb_array_length(p_links) > 8 then
    raise exception 'You can add up to eight social links';
  end if;

  perform 1 from public.profiles where id = v_user_id for update;
  if not found then raise exception 'Profile not found'; end if;

  delete from public.profile_social_links where profile_id = v_user_id;

  for v_item in select value from jsonb_array_elements(p_links)
  loop
    v_service := lower(coalesce(v_item->>'service_key', ''));
    v_handle := btrim(coalesce(v_item->>'handle', ''));
    if v_service not in ('instagram','tiktok','whatsapp','telegram','youtube','x','facebook','linkedin') then
      raise exception 'Unsupported social platform';
    end if;
    if v_service = any(v_seen) then
      raise exception 'Each social platform can be added only once';
    end if;
    if char_length(v_handle) < 1 or char_length(v_handle) > 100 then
      raise exception 'Enter a valid account identifier';
    end if;

    if v_service = 'whatsapp' then
      v_handle := regexp_replace(v_handle, '[^0-9]', '', 'g');
      if v_handle !~ '^[1-9][0-9]{7,14}$' then
        raise exception 'WhatsApp numbers must include the country code and contain 8–15 digits';
      end if;
    elsif v_service = 'instagram' then
      v_handle := regexp_replace(v_handle, '^@', '');
      if v_handle !~ '^[A-Za-z0-9._]{1,30}$' then raise exception 'Invalid Instagram username'; end if;
    elsif v_service = 'tiktok' then
      v_handle := regexp_replace(v_handle, '^@', '');
      if v_handle !~ '^[A-Za-z0-9._]{2,24}$' then raise exception 'Invalid TikTok username'; end if;
    elsif v_service = 'telegram' then
      v_handle := regexp_replace(v_handle, '^@', '');
      if v_handle !~ '^[A-Za-z0-9_]{5,32}$' then raise exception 'Invalid Telegram username'; end if;
    elsif v_service = 'youtube' then
      v_handle := regexp_replace(v_handle, '^@', '');
      if v_handle !~ '^[A-Za-z0-9._-]{3,30}$' then raise exception 'Invalid YouTube handle'; end if;
    elsif v_service = 'x' then
      v_handle := regexp_replace(v_handle, '^@', '');
      if v_handle !~ '^[A-Za-z0-9_]{1,15}$' then raise exception 'Invalid X username'; end if;
    elsif v_service = 'facebook' then
      if v_handle !~ '^[A-Za-z0-9.]{5,50}$' then raise exception 'Invalid Facebook username'; end if;
    elsif v_service = 'linkedin' then
      if v_handle !~ '^[A-Za-z0-9-]{3,100}$' then raise exception 'Invalid LinkedIn public profile identifier'; end if;
    end if;

    v_position := v_position + 1;
    v_seen := array_append(v_seen, v_service);
    insert into public.profile_social_links(profile_id, service_key, handle, position)
    values (v_user_id, v_service, v_handle, v_position);
  end loop;

  get diagnostics v_count = row_count;
  return v_position;
end;
$$;

revoke all on function public.replace_profile_social_links(jsonb) from public, anon;
grant execute on function public.replace_profile_social_links(jsonb) to authenticated;
