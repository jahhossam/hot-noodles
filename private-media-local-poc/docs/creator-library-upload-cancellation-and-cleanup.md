# Creator Library upload cancellation and staging cleanup

This is a branch-only implementation. It does not apply migrations to the hosted
Supabase project, create a hosted bucket, deploy a gateway, or start a worker.

## Lifecycle

1. The creator calls `DELETE /api/creator-library/uploads/:uploadId` with a
   valid Supabase access token.
2. The gateway scopes the request to the authenticated creator and atomically
   transitions an eligible `created`, `uploading`, or `uploaded` session to
   `cancelled`. A session whose expiry has already passed is transitioned to
   `expired` instead.
3. The same database transaction inserts one cleanup job for the session's
   immutable staging bucket and server-generated object key. The unique
   upload-session constraint makes repeat requests idempotent.
4. The state transition immediately makes the browser's TUS RLS predicate
   false. The browser cannot continue uploading or delete the object itself.
5. When the gateway is listening, it runs a bounded expiry sweep immediately
   and then every 60 seconds. The sweep uses `FOR UPDATE SKIP LOCKED`, expires
   only `created`, `uploading`, or `uploaded` sessions whose expiry has
   passed, and inserts cleanup jobs in the same SQL statement.
6. The independent cleanup worker claims jobs with a lease. It asks Storage to
   delete only the exact server-generated staging object using a short-lived
   JWT scoped to the cleanup job ID and current lease token. A missing object
   is treated as already cleaned.
7. Completion, retry, and dead-letter transitions are fenced by the current
   job ID, lease token, and unexpired lease. A reclaimed worker cannot complete
   or fail another worker's job.

Processing and processed uploads cannot be cancelled through this endpoint.
Their media lifecycle must use the processing/review/removal workflow instead.

## Permission separation

- The gateway can read and insert cleanup jobs, but cannot claim or complete
  them.
- `private_media_creator_library_cleanup_worker` is a NOLOGIN,
  NOINHERIT, NOBYPASSRLS capability role. The worker's dedicated login must be
  provisioned out of band and granted membership in this role.
- Supabase Storage requires a target-row read while performing DELETE. The
  cleanup role therefore has SELECT and DELETE on Storage objects, but its
  SELECT policy permits only the exact object under a live cleanup lease and
  a DELETE operation. It has no INSERT or UPDATE privilege.
- The role can read only the Creator Library staging bucket metadata needed by
  Storage. It cannot read the upload-session table.
- The cleanup JWT contains the exact bucket, object key, creator, upload
  session, cleanup job, lease token, operation, and a maximum 60-second expiry.
  It is not a service-role JWT and is never returned to the browser.
- The existing read-only Creator Library Storage verification role remains
  separate and cannot delete objects.

## Worker configuration

Run from `private-media-local-poc` after the migration has been applied in a
disposable or intentionally provisioned environment:

```sh
npm run creator-library:cleanup-worker
```

Required environment variables:

- `CREATOR_LIBRARY_CLEANUP_DATABASE_URL`: dedicated PostgreSQL login URL.
  For a remote database, TLS must be required. The login must be a member of
  `private_media_creator_library_cleanup_worker`, and must be NOINHERIT and
  NOBYPASSRLS.
- `SUPABASE_URL`: Supabase project URL (HTTPS outside local tests).
- `SUPABASE_PUBLISHABLE_KEY`: publishable API key.
- `SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SUBJECT`: dedicated UUID subject
  used for the Storage worker JWT.
- Exactly one of:
  - `SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SIGNING_JWK`: imported ES256
    P-256 private JWK with a key ID trusted by the Supabase project.
  - `SUPABASE_CREATOR_LIBRARY_CLEANUP_LEGACY_JWT_SECRET`: explicit legacy
    HS256 secret for projects that still use that signing configuration.

The gateway process uses its existing `CREATOR_LIBRARY_DATABASE_URL` login
(member of `private_media_gateway`) to run expiry sweeps. The cleanup worker
uses its separate cleanup-only database login. Do not reuse the gateway login
for the worker.

## Verification status

Unit tests cover creator scoping, immediate cancellation, already-expired
sessions, atomic queue insertion, bounded expiry batches, SKIP LOCKED claims,
lease fencing, retries, token scope, exact-object Storage DELETE requests,
idempotent 404 handling, and rejection of invalid object paths.

The PostgreSQL migration/authorization workflow must verify the new role,
table RLS, Storage policies, and grants. Until the live disposable Storage
DELETE path has passed, treat the adapter and SQL policy as implemented but not
fully integration-verified. No production cleanup worker should be started.
