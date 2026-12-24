# View Once processing worker — queue foundation

**Status:** queue primitives only; not connected to uploads or production media processing.

## Durable job lifecycle

The queue migration adds one idempotent processing job per upload session. The trusted gateway enqueues the job in the same PostgreSQL transaction that records upload finalization. The worker claims jobs with `FOR UPDATE SKIP LOCKED`, receives a random lease token, and must heartbeat before its lease expires. Every heartbeat, completion, and failure update is fenced by both job ID and lease token, so a stale worker cannot complete a job reclaimed by another worker.

- States: `queued → processing → completed`, or retry to `queued`, or terminal `dead`; administrative cancellation is reserved for a future controlled operation.
- Attempts are bounded (default maximum 5); retry delay uses capped exponential backoff.
- A crashed worker's job becomes claimable after lease expiry.
- Queue payload is deliberately limited to the upload-session UUID. The worker must reload and validate owner, session state, quarantine object key, expected size/hash, and expiry from PostgreSQL; it must not trust client-supplied object paths.
- Output object keys must be deterministic per upload session so a retry can safely reconcile an already-uploaded rendition.
- Publication remains a separate transaction after processing verification; queue completion alone must never grant playback access.

## Security boundary

A separate `private_media_worker` NOLOGIN role is created. Provision a distinct backend-only login in the deployment environment and grant it this role; do not reuse the gateway's credentials or Supabase service-role key. The worker role can only select/update queue rows under RLS. The gateway role can only insert queue rows. This reference SQL must be reviewed against the exact hosted Supabase roles and deployed by a database owner; it is not auto-applied.

## Not yet implemented

This commit does not start a worker process, download quarantine media, invoke FFmpeg, scan malware, upload renditions, or change upload-session states. Those steps require a separately isolated container/runtime with CPU, memory, disk, wall-clock, process-count and output-size limits, pinned patched FFmpeg, read-only input mount, non-root UID, no network egress except narrowly scoped Storage access, and cleanup on termination. A worker must only transition an upload to `validated` after all checks pass; failures stay private and cannot be published.
