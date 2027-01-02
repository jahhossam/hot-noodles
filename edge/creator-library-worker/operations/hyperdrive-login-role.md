# Provisioning the Hyperdrive PostgreSQL login

This is a manual, separately reviewed production operation. Do not use the
Supabase `postgres` or `service_role` identity in Hyperdrive.

## Why a separate login is required

The database already contains the NOLOGIN role `private_media_gateway`.
It owns the narrow table/function grants needed by the trusted gateway.
The Hyperdrive connection must authenticate as a separate LOGIN role with
NOINHERIT, then the Worker explicitly runs:

```sql
SET ROLE private_media_gateway;
```

The login itself must not be a superuser and must not have BYPASSRLS.

## SQL to run in the Hot-noodles Supabase SQL Editor

Run this only in project `uqtrujlkxkvercdcdwml`:

```sql
CREATE ROLE creator_library_hyperdrive_login
  LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

GRANT private_media_gateway TO creator_library_hyperdrive_login
  WITH INHERIT FALSE, SET TRUE;
```

Then set a unique, high-entropy password for this role using Supabase's
supported database-role password workflow. Do not commit it, paste it into
ChatGPT, or store it in GitHub. Keep it only in the Cloudflare Hyperdrive
connection configuration.

If the SQL editor or Postgres version rejects the role-membership options,
stop and inspect the server version; do not weaken the role or use an
administrative account as a workaround.

## Verify before creating Hyperdrive

Run this read-only query:

```sql
SELECT r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls,
       pg_has_role(r.oid, 'private_media_gateway', 'MEMBER') AS can_assume_gateway
FROM pg_roles r
WHERE r.rolname = 'creator_library_hyperdrive_login';
```

Expected: one row, `rolcanlogin=true`, `rolsuper=false`,
`rolbypassrls=false`, `can_assume_gateway=true`.

Do not create Hyperdrive until the expected result is confirmed. The Worker
readiness check also requires the connection to switch to
`private_media_gateway` successfully.

## Remaining connection details

Create a Hyperdrive configuration in the same Cloudflare account and region
as the Hot-noodles Supabase database, using the Supabase PostgreSQL connection
endpoint and this dedicated role. Keep the password in Cloudflare's secure
connection configuration. Bind the resulting Hyperdrive ID to the Worker as
`HYPERDRIVE`. Do not put the connection string in repository files or
ordinary Worker variables.

This document does not create the role, set a password, create Hyperdrive,
or deploy a Worker.
