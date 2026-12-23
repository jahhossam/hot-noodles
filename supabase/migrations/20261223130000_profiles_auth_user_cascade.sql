-- Account deletion prerequisite: make Auth user deletion cascade to the matching profile.
-- Abort rather than silently deleting or adopting orphan profile rows.
do $$
begin
  if exists (
    select 1
    from public.profiles p
    left join auth.users u on u.id = p.id
    where u.id is null
  ) then
    raise exception
      'Cannot add profiles -> auth.users foreign key: orphan profiles exist. Resolve them explicitly, then rerun this migration.';
  end if;
end
$$;

alter table public.profiles
  add constraint profiles_auth_user_id_fkey
  foreign key (id)
  references auth.users (id)
  on delete cascade
  not valid;

alter table public.profiles
  validate constraint profiles_auth_user_id_fkey;
