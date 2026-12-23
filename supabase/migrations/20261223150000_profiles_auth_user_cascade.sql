-- Ensure Auth deletion removes the corresponding application profile and
-- all profile-owned rows that already cascade from public.profiles.
--
-- Preflight is deliberately fail-closed: never delete or rewrite orphan
-- profiles automatically. Resolve any reported rows through a reviewed,
-- explicit data-repair process before retrying this migration.

do $$
declare
  orphan_count bigint;
begin
  select count(*)
    into orphan_count
  from public.profiles p
  left join auth.users u on u.id = p.id
  where u.id is null;

  if orphan_count > 0 then
    raise exception
      'Cannot add profiles -> auth.users cascade: % orphan profile row(s) exist. Resolve them explicitly first.',
      orphan_count;
  end if;
end
$$;

alter table public.profiles
  add constraint profiles_id_auth_users_fkey
  foreign key (id)
  references auth.users(id)
  on delete cascade
  not valid;

alter table public.profiles
  validate constraint profiles_id_auth_users_fkey;
