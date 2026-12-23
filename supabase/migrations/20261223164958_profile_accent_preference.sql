-- Persist each member's accent palette choice across devices.
alter table public.profiles
  add column if not exists accent_preference text not null default 'red'
  check (accent_preference in ('red', 'violet', 'blue', 'emerald', 'amber'));
