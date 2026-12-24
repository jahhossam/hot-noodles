# View Once processing worker — queue foundation

**Status:** durable queue plus a dependency-injected worker orchestration layer; a production PostgreSQL processing adapter is now implemented; the Storage adapter is still not connected.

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
- Supabase Storage uses a separate custom JWT role, provisionally `private_media_storage_worker`. Supabase documents custom Storage roles by granting the role to `authenticator` and granting `anon` to the custom role. The worker will mint a short-lived JWT server-side for each claimed job, with only the exact source/rendition/poster object keys in claims. RLS on `storage.objects` will restrict source reads to authenticated object GET/info operations and output writes to those exact output keys. It must not use the Supabase service-role/secret key.
- Do not use signed URLs for worker transfers: Storage documents that signed URLs bypass the object policy after creation. Use authenticated requests with the narrowly scoped custom role instead.

References: [Supabase custom Storage roles](https://supabase.com/docs/guides/storage/schema/custom-roles), [Storage access control](https://supabase.com/docs/guides/storage/security/access-control), and [operation-aware Storage helpers](https://supabase.com/docs/guides/storage/schema/helper-functions).

The current queue migration creates only the database queue role and INSERT/SELECT/UPDATE queue grants. It does not yet provision the Storage role, its object policies, or the additional upload-session permissions. This reference SQL must be reviewed against the exact hosted Supabase roles and deployed by a database owner; it is not auto-applied.

## Worker orchestration added

`src/view-once-processing-worker.js` implements one-job orchestration with injected adapters. It reloads authoritative metadata by upload-session ID, validates session state/expiry/object-key prefix/expected size/hash, downloads the quarantine object to a private temporary directory, verifies its actual SHA-256, invokes the isolated media processor, independently verifies the rendition/poster sizes and hashes, uploads to deterministic private keys, and calls one atomic completion method.

The completion adapter contract is intentionally strict: `completeProcessingJob()` must in one PostgreSQL transaction verify the current unexpired job lease token, persist the rendition and poster metadata, transition the upload session from `finalized` to a non-publishable `processed` state, and mark the job `completed`. It must never set `validated` or publish the clip. A separate queue completion call is not safe because a lease could expire between persisting the processed output and completing the job. A separate moderation/rights gate must move `processed` to `validated` only after the required checks pass. If the fence fails, uploaded outputs remain private and a retry can reconcile them by deterministic key.

The worker heartbeats during processing, stops before further writes when the lease is lost, uses normalized error codes only, and removes its temporary work directory. Unit tests use synthetic bytes and fake adapters only.

## PostgreSQL adapter added

`PostgresViewOnceProcessingRepository` reads only finalized, unexpired, checksum-matched sessions. Completion locks the job row under its current unexpired lease token, changes the upload session to `processed`, then completes the queue job in the same transaction. If either fence fails, the transaction rolls back. RLS and column-level grants restrict the worker to `finalized → processed`; it cannot set `validated` or `published`. The publication repository now uses the processed rendition and generated poster, never the quarantined source.

## Not yet implemented
- Supabase Storage adapter using a dedicated custom JWT role with exact-object RLS claims; do not use the service-role key for this worker.
- Malware/parser-risk screening and moderation/rights workflows. FFmpeg technical validation does not prove consent, copyright ownership or legality; the worker's `processed` state must not be treated as publishable.
- Actual worker process startup or deployment.

The runtime must be a separate container with CPU, memory, disk, wall-clock, process-count and output-size limits, pinned patched FFmpeg/FFprobe, non-root UID, read-only source input, no network egress except the narrowly scoped Storage API, and termination cleanup. Until the missing adapters and runtime controls exist, this orchestration is testable code but cannot process production uploads.
