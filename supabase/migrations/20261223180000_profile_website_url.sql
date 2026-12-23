-- Optional public website link shown on member profiles.
-- The value is normalized and protocol-validated by the profile editor.
alter table public.profiles
  add column if not exists website_url text;

alter table public.profiles
  drop constraint if exists profiles_website_url_length_check;

alter table public.profiles
  add constraint profiles_website_url_length_check
  check (
    website_url is null
    or (char_length(website_url) <= 200 and website_url ~* '^https?://')
  );

comment on column public.profiles.website_url is
  'Optional public HTTP(S) website or portfolio URL displayed on the member profile.';
