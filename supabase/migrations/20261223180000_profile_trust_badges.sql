-- Authoritative profile trust badges.
-- Staged only: apply after 20261223130000_private_account_visibility.sql.
-- Badge issuance/revocation is reserved for trusted server-side administration.
create table if not exists public.profile_badges (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  badge_key text not null check (badge_key in ('verified', 'creator', 'early_member')),
  issued_at timestamptz not null default now(),
  issued_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  constraint profile_badges_revocation_after_issue check (revoked_at is null or revoked_at >= issued_at)
);

create unique index if not exists profile_badges_one_active_key
  on public.profile_badges (profile_id, badge_key)
  where revoked_at is null;
create index if not exists profile_badges_profile_active
  on public.profile_badges (profile_id, issued_at desc)
  where revoked_at is null;

alter table public.profile_badges enable row level security;
grant select on public.profile_badges to anon, authenticated;

drop policy if exists "Visible profile badges follow profile visibility" on public.profile_badges;
create policy "Visible profile badges follow profile visibility"
  on public.profile_badges for select to anon, authenticated
  using ((select private.can_view_profile(profile_id)));

-- Intentionally no INSERT, UPDATE or DELETE policies for end users.
-- Trusted issuance must use a protected server-side admin path/service role.
