# View Once processing worker — queue foundation

**Status:** durable processing and validation queues, worker orchestration, PostgreSQL adapters, per-object Storage JWT issuer, authenticated Storage adapter, and reference Storage worker policies are implemented and covered by isolated CI tests. Hosted Supabase role/policy validation, runtime provisioning, and production deployment remain outstanding.

## Durable job lifecycle

The queue migration adds one idempotent processing job per upload session. The trusted gateway enqueues the job in the same PostgreSQL transaction that records upload finalization. The worker claims jobs with `FOR UPDATE SKIP LOCKED`, receives a random lease token, and must heartbeat before its lease expires. Every heartbeat, completion, and failure update is fenced by both job ID and lease token, so a stale worker cannot complete a job reclaimed by another worker.

- States: `queued → processing → completed`, or retry to `queued`, or terminal `dead`; administrative cancellation is reserved for a future controlled operation.
- Attempts are bounded (default maximum 5); retry delay uses capped exponential backoff.
- A crashed worker's job becomes claimable after lease expiry.
- Queue payload is deliberately limited to the upload-session UUID. The worker must reload and validate owner, session state, quarantine object key, expected size/hash, and expiry from PostgreSQL; it must not trust client-supplied object paths.
- Output object keys must be deterministic per upload session so a retry can safely reconcile an already-uploaded rendition.
- Publication remains a separate transaction after processing verification; queue completion alone must never grant playback access.

## Security boundary

The database worker and Storage worker identities must be separate:

- `private_media_worker` is the PostgreSQL `NOLOGIN NOINHERIT NOBYPASSRLS` role. Provision a distinct backend-only database login and grant it this role. It can claim and update queue rows; the processed-state migration grants only the exact upload-session columns needed for source metadata reads and the one-way `finalized → processed` transition. It must not inherit gateway credentials.
- Supabase Storage uses a separate custom JWT role, `private_media_storage_worker`, for exact-object reads and inserts. The reference SQL grants this role to `authenticator`, gives it direct SELECT/INSERT only, and sets it to `NOLOGIN NOINHERIT NOBYPASSRLS`; it deliberately does not inherit `anon` grants. Matching RESTRICTIVE guards prevent existing `PUBLIC` policies from widening access. The issuer supports an imported ES256 P-256 private JWK (preferred) and an explicitly configured legacy HS256 signing secret for projects that have not migrated. It mints at most 60-second tokens scoped to one operation, bucket, and exact object key. Reads are restricted to configured quarantine/rendition/poster prefixes; inserts are restricted to rendition/poster prefixes. A separate `private_media_cleanup_storage_worker` token is minted only for a staging-object delete tied to a cleanup job UUID and lease token. Never use the Supabase service-role/secret API key as a JWT signing secret. Object listing, updates, upserts, and signed URLs are not provided by the processing adapter.
- Do not use signed URLs for worker transfers: Storage documents that signed URLs bypass the object policy after creation. Use authenticated requests with the narrowly scoped custom role instead.

References: [Supabase custom Storage roles](https://supabase.com/docs/guides/storage/schema/custom-roles), [Storage access control](https://supabase.com/docs/guides/storage/security/access-control), and [operation-aware Storage helpers](https://supabase.com/docs/guides/storage/schema/helper-functions).

The Storage worker role and exact-object policies are present in the reference SQL and migration, but remain unapplied to hosted Supabase. Hosted role grants, JWT signing-key configuration, bucket settings, and policy behavior must be reviewed and validated against the actual project before enabling the workers.

## Worker orchestration added

`src/view-once-processing-worker.js` implements one-job orchestration with injected adapters. It reloads authoritative metadata by upload-session ID, validates session state/expiry/object-key prefix/expected size/hash, downloads the quarantine object to a private temporary directory, verifies its actual SHA-256, invokes the isolated media processor, independently verifies the rendition/poster sizes and hashes, uploads to deterministic private keys, and calls one atomic completion method.

The completion adapter contract is intentionally strict: `completeProcessingJob()` must in one PostgreSQL transaction verify the current unexpired job lease token, persist the rendition and poster metadata, transition the upload session from `finalized` to a non-publishable `processed` state, and mark the job `completed`. It must never set `validated` or publish the clip. A separate queue completion call is not safe because a lease could expire between persisting the processed output and completing the job. A separate moderation/rights gate must move `processed` to `validated` only after the required checks pass. If the fence fails, uploaded outputs remain private and a retry can reconcile them by deterministic key.

The worker heartbeats during processing, stops before further writes when the lease is lost, uses normalized error codes only, and removes its temporary work directory. Unit tests use synthetic bytes and fake adapters only.

## PostgreSQL adapter added

`PostgresViewOnceProcessingRepository` reads only finalized, unexpired, checksum-matched sessions. Completion locks the job row under its current unexpired lease token, changes the upload session to `processed`, then completes the queue job in the same transaction. If either fence fails, the transaction rolls back. RLS and column-level grants restrict the worker to `finalized → processed`; it cannot set `validated` or `published`. The publication repository now uses the processed rendition and generated poster, never the quarantined source.

## Storage adapter added

`src/supabase-view-once-storage.js` exposes `createConfiguredSupabaseViewOnceStorage()` to compose the authenticated Storage HTTP adapter with the server-side token issuer. It uses the publishable API key and per-operation, per-object JWTs. Downloads stream to private temporary files with a hard byte cap. Uploads are create-only (`x-upsert: false`); retries first compare the existing object's full byte count and SHA-256, and refuse to overwrite a conflicting object. The processing adapter does not expose listing or deletion. Staging cleanup is handled by a separate lease-fenced cleanup worker and cleanup-only Storage token.

`sql/view_once_storage_worker.sql` is a reference-only hosted Supabase SQL script. It creates the custom role and exact-object SELECT/INSERT policies. Review the project's role grants and signing-key configuration before applying it; the local PostgreSQL CI database does not emulate the hosted Storage API/RLS environment.

## Required private runtime configuration

Set these only in the isolated worker's server-side secret/configuration store; never in React/Vite `VITE_*` variables or committed files:

- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_STORAGE_BUCKET`.
- `SUPABASE_STORAGE_WORKER_SUBJECT`: dedicated UUID service subject.
- `SUPABASE_STORAGE_WORKER_SIGNING_JWK`: imported ES256 P-256 private JWK JSON, including `kid` and private `d`; this private key must be generated/imported by the project owner and stored only in the worker secret manager. The issuer also supports `SUPABASE_LEGACY_JWT_SECRET` only for a project still using its legacy HS256 JWT secret; do not configure both.
- `VIEW_ONCE_QUARANTINE_PREFIX`, `VIEW_ONCE_RENDITION_PREFIX`, `VIEW_ONCE_POSTER_PREFIX`: three distinct, normalized object-key prefixes.

Supabase's current signing-key guidance recommends asymmetric signing keys and explains that private keys imported into the project cannot later be extracted. The worker must retain its own private key copy in a secret manager. A publishable API key belongs in `apikey`; the custom JWT belongs in `Authorization`. The legacy secret is not the `sb_secret_...` API key.

## Runtime entry points and current boundary

The worker runners are implemented as separate processes:

- `npm run view-once:processing-worker` uses `VIEW_ONCE_PROCESSING_DATABASE_URL` and the `private_media_worker` database role.
- `npm run view-once:validation-worker` uses `VIEW_ONCE_VALIDATION_DATABASE_URL` and the `private_media_validator` database role.
- `npm run view-once:cleanup-worker` uses `VIEW_ONCE_CLEANUP_DATABASE_URL` and a dedicated login granted membership in `private_media_cleanup_worker`.

All three also require the Supabase URL, private bucket, publishable API key, dedicated Storage worker subject, signing configuration, and the three distinct object-key prefixes described above. Processing and validation additionally require FFmpeg and FFprobe. These commands have been syntax-checked and their orchestration is unit-tested; they have not been provisioned or run against hosted Supabase.

The HTTP server in `src/server.js` remains a **local proof-of-concept gateway**, not the production gateway. It defaults to demo/in-memory behavior, binds to `127.0.0.1`, and includes local test routes and fixtures. Its optional PostgreSQL/Supabase paths do not by themselves turn it into a production deployment. The React app's optional gateway URL is only a routing configuration; it does not supply or host this server.

## Remaining production blockers

- Hosted Supabase Storage RLS integration test using the actual project's configured role, bucket and signing key. Do not put signing secrets in source control or reuse a service-role key.
- Dedicated production gateway implementation/review, durable upload-session handling, hardened network binding/reverse-proxy configuration, production observability and rate/size controls.
- Runtime provisioning for the three workers, with CPU, memory, disk, wall-clock, process-count and output-size limits, pinned patched FFmpeg/FFprobe, non-root UID, read-only source input, restricted network egress, and termination cleanup.
- Malware/parser-risk screening and moderation/rights workflows. FFmpeg technical validation does not prove consent, copyright ownership or legality; `processed` and technically `validated` states must not be treated as published content without the separate approval gate.

Until those items are complete and hosted Supabase policies are independently verified, this remains tested implementation code and must not process production uploads.
