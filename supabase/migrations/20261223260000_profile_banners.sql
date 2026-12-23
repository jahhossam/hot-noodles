-- Private profile banners. Access is granted only to the profile owner
-- and viewers who pass the existing private-account audience function.

alter table public.profiles
  add column if not exists banner_path text,
  add column if not exists banner_position_x smallint not null default 50,
  add column if not exists banner_position_y smallint not null default 50;

alter table public.profiles
  drop constraint if exists profiles_banner_path_owner_check,
  drop constraint if exists profiles_banner_position_x_check,
  drop constraint if exists profiles_banner_position_y_check;

alter table public.profiles
  add constraint profiles_banner_path_owner_check
    check (
      banner_path is null
      or (
        char_length(banner_path) <= 300
        and split_part(banner_path, '/', 1) = id::text
        and split_part(banner_path, '/', 2) <> ''
      )
    ),
  add constraint profiles_banner_position_x_check
    check (banner_position_x between 0 and 100),
  add constraint profiles_banner_position_y_check
    check (banner_position_y between 0 and 100);

-- Private bucket: signed URLs are short-lived and require an audience check
-- at the moment they are issued.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-banners',
  'profile-banners',
  false,
  8388608,
  array['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Profile banners readable by profile audience" on storage.objects;
create policy "Profile banners readable by profile audience"
  on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'profile-banners'
    and exists (
      select 1
      from public.profiles p
      where p.id::text = (storage.foldername(name))[1]
        and (select private.can_view_profile(p.id))
    )
  );

drop policy if exists "Members upload own profile banners" on storage.objects;
create policy "Members upload own profile banners"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'profile-banners'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Members delete own profile banners" on storage.objects;
create policy "Members delete own profile banners"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'profile-banners'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
