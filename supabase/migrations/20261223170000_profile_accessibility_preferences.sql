-- Persist accessibility preferences on each member profile.
-- Constrained values prevent arbitrary CSS or unbounded preference payloads.
alter table public.profiles
  add column if not exists motion_preference text not null default 'system'
    check (motion_preference in ('system', 'reduce', 'full')),
  add column if not exists text_size_preference text not null default 'standard'
    check (text_size_preference in ('standard', 'large', 'largest')),
  add column if not exists contrast_preference text not null default 'standard'
    check (contrast_preference in ('standard', 'high'));
