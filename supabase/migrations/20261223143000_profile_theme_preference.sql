-- Persist each member's appearance preference across devices.
alter table public.profiles
  add column if not exists theme_preference text not null default 'system'
  check (theme_preference in ('system', 'light', 'dark'));
