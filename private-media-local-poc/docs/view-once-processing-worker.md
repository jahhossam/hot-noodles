# View Once processing worker — queue foundation

**Status:** durable queue, dependency-injected worker orchestration, PostgreSQL processing adapter, and a narrowly scoped Supabase Storage HTTP adapter are implemented. The per-object JWT issuer and hosted Storage RLS validation remain outstanding.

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
- Supabase Storage uses a separate custom JWT role, provisionally `private_media_storage_worker`. Supabase documents custom Storage roles by granting the role to `authenticator` and granting `anon` to the custom role. The adapter requests a short-lived JWT from an injected token provider for each operation and exact object key. Required claims are `role=private_media_storage_worker`, `storage_operation=select|insert`, `storage_bucket`, and `storage_object_key`; the issuer must sign using the project's supported JWT signing key and keep that key server-side. The reference SQL grants only SELECT/INSERT and uses those claims to restrict each token to one object. The adapter has no list, delete, update, upsert, signed-URL, or service-role path.
- Do not use signed URLs for worker transfers: Storage documents that signed URLs bypass the object policy after creation. Use authenticated requests with the narrowly scoped custom role instead.

References: [Supabase custom Storage roles](https://supabase.com/docs/guides/storage/schema/custom-roles), [Storage access control](https://supabase.com/docs/guides/storage/security/access-control), and [operation-aware Storage helpers](https://supabase.com/docs/guides/storage/schema/helper-functions).

The current queue migration creates only the database queue role and INSERT/SELECT/UPDATE queue grants. It does not yet provision the Storage role, its object policies, or the additional upload-session permissions. This reference SQL must be reviewed against the exact hosted Supabase roles and deployed by a database owner; it is not auto-applied.

## Worker orchestration added

`src/view-once-processing-worker.js` implements one-job orchestration with injected adapters. It reloads authoritative metadata by upload-session ID, validates session state/expiry/object-key prefix/expected size/hash, downloads the quarantine object to a private temporary directory, verifies its actual SHA-256, invokes the isolated media processor, independently verifies the rendition/poster sizes and hashes, uploads to deterministic private keys, and calls one atomic completion method.

The completion adapter contract is intentionally strict: `completeProcessingJob()` must in one PostgreSQL transaction verify the current unexpired job lease token, persist the rendition and poster metadata, transition the upload session from `finalized` to a non-publishable `processed` state, and mark the job `completed`. It must never set `validated` or publish the clip. A separate queue completion call is not safe because a lease could expire between persisting the processed output and completing the job. A separate moderation/rights gate must move `processed` to `validated` only after the required checks pass. If the fence fails, uploaded outputs remain private and a retry can reconcile them by deterministic key.

The worker heartbeats during processing, stops before further writes when the lease is lost, uses normalized error codes only, and removes its temporary work directory. Unit tests use synthetic bytes and fake adapters only.

## PostgreSQL adapter added

`PostgresViewOnceProcessingRepository` reads only finalized, unexpired, checksum-matched sessions. Completion locks the job row under its current unexpired lease token, changes the upload session to `processed`, then completes the queue job in the same transaction. If either fence fails, the transaction rolls back. RLS and column-level grants restrict the worker to `finalized → processed`; it cannot set `validated` or `published`. The publication repository now uses the processed rendition and generated poster, never the quarantined source.

## Storage adapter added

`src/supabase-view-once-storage.js` uses authenticated Storage HTTP requests with a publishable API key and injected per-operation token provider. Downloads stream to private temporary files with a hard byte cap. Uploads are create-only (`x-upsert: false`); retries first compare the existing object's full byte count and SHA-256, and refuse to overwrite a conflicting object. The adapter does not expose listing or deletion.

`sql/view_once_storage_worker.sql` is a reference-only hosted Supabase SQL script. It creates the custom role and exact-object SELECT/INSERT policies. Review the project's role grants and signing-key configuration before applying it; the local PostgreSQL CI database does not emulate the hosted Storage API/RLS environment.

## Not yet implemented
- The production JWT token issuer and hosted Supabase Storage RLS integration test. Do not put signing secrets in source control or reuse a service-role key.
- Malware/parser-risk screening and moderation/rights workflows. FFmpeg technical validation does not prove consent, copyright ownership or legality; the worker's `processed` state must not be treated as publishable.
- Actual worker process startup or deployment.

The runtime must be a separate container with CPU, memory, disk, wall-clock, process-count and output-size limits, pinned patched FFmpeg/FFprobe, non-root UID, read-only source input, no network egress except the narrowly scoped Storage API, and termination cleanup. Until the missing adapters and runtime controls exist, this orchestration is testable code but cannot process production uploads.
