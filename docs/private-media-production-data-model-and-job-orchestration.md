# Private Media — Production Data Model and Job Orchestration Contract

**Status:** Proposed logical design; not SQL, migration or production approval.  
**Date:** 2026-12-23  
**Authority:** This document is the current data-model and job-orchestration companion to [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md) and [Creator Library Media-Processing Pipeline](../private-media-local-poc/docs/creator-library-media-processing-pipeline.md).

> Supabase private Storage is the approved initial provider for both products. Telegram-specific origin mappings and transfer jobs in older documents are superseded. This document does not authorize production changes, paid resources, testing, bucket creation, migrations, worker deployment or gateway deployment.

## 1. Scope and invariants

This design connects the Creator Library upload lifecycle to durable processing, moderation and publication while preserving the separate View Once domain.

Non-negotiable invariants:

1. Supabase Auth user ID remains the canonical account identity; do not create a second identity system.
2. Creator Library membership is scoped to one creator. Following a creator is not an entitlement.
3. View Once claims/completion and Creator Library membership/playback authorization remain separate state machines.
4. Every media object is private. Client-facing APIs return opaque application IDs, never bucket names, object keys, service credentials or permanent storage URLs.
5. Every playback, thumbnail, download and Range request rechecks current authorization and resource state.
6. Only server-side code may create processing jobs, advance trusted states, select storage object references or approve publication.
7. Job delivery is at-least-once. All handlers and external side effects must be idempotent and fenced against stale workers.
8. A removal/restriction blocks new access immediately, even while byte deletion is asynchronous.
9. No payments, checkout, prices, wallet, credits, earnings or payout schema is included.
10. No SQL, buckets, policies, queue, worker, gateway or production configuration is created by this design.

## 2. Proposed database placement

Use existing exposed `public.profiles` and Supabase Auth for identity. Keep internal media control-plane records in a non-exposed schema (proposed name: `private`) unless a reviewed Data API/RLS design demonstrates a justified need for exposure.

Suggested logical relations below are names, not approved physical table names. Prefixes are illustrative. Avoid making private tables reachable through broad views or default Data API grants. If an API-facing projection is later needed, use a narrowly scoped server API or a reviewed security-invoker view with explicit grants and RLS.

### 2.1 Creator and catalogue

**creator_libraries**
- `id` UUID primary key.
- `owner_user_id` FK to `auth.users(id)`.
- public identity/offer metadata fields only; no member catalogue data.
- `state`: draft, active, paused, retired, restricted.
- timestamps and optimistic `version`.
- unique owner for the initial one-library-per-creator model.

**creator_library_videos**
- `id`, `library_id`, `owner_user_id`.
- title, optional description, safe catalogue metadata.
- `lifecycle_state`: draft, upload_pending, processing, ready_for_review, publishable, published, removed, rejected, failed.
- `current_published_asset_id` nullable until first publication.
- `downloads_enabled` boolean, default false.
- moderation state/reference, publication/removal timestamps, timestamps, `version`.
- FK/consistency constraints ensure library owner equals video owner.
- A video cannot be published while restricted, removed, rejected, or without a verified asset and approved moderation decision.

**creator_media_assets**
- `id`, `video_id`, `owner_user_id`, immutable `asset_version`.
- source checksum and actual byte size; validated duration and media metadata.
- `processing_state`, `pipeline_version`, `source_object_ref_id`, timestamps, `version`.
- unique (video_id, asset_version).
- Never store a public URL or client-controlled object path.
- A new upload/reprocess creates a new immutable asset version; it does not overwrite an approved rendition.

**creator_media_outputs**
- `id`, `asset_id`, `output_kind` (playback, poster, thumbnail, selected_cover).
- immutable output version, server-computed checksum, byte size, validated media metadata.
- `object_ref_id`, `state` (writing, verified, superseded, deletion_pending, deleted, failed).
- unique (asset_id, output_kind, output_version).
- Only verified outputs can be selected for publication. The selected cover is a server-generated image derived from a validated frame or separately validated upload.

### 2.2 Storage object registry

**private_media_objects** (server-only)
- `id` UUID; opaque reference used internally.
- `product`: view_once or creator_library.
- `asset_id` or `clip_id` as appropriate; enforce exactly one parent.
- `purpose`: source_quarantine, processing_output, playback, thumbnail, staging_part.
- `provider`: initially supabase_storage.
- private bucket identifier and opaque object key; never returned to clients.
- provider object version/generation where available.
- actual size, SHA-256, content type verified by server.
- `state`: reserved, present, verified, deletion_pending, deleted, missing.
- timestamps and retention class.

All reads/writes go through a server-side storage adapter. Object references must be generated by the server, not accepted as arbitrary client-supplied bucket/key pairs. Service credentials remain in server secrets, never in database rows or client bundles. Do not reuse the existing image-only `private-media` bucket.

### 2.3 Upload sessions

**creator_upload_sessions**
- `id`, `video_id`, `library_id`, `creator_user_id`, `asset_id`.
- `state`: reserved, uploading, uploaded, finalizing, finalized, cancelled, expired, failed.
- expected size/checksum as untrusted hints; server-confirmed received size/checksum separately.
- source object reference; upload protocol/version; expiry and idle deadline.
- idempotency key, fencing generation, `version`, timestamps.
- unique (creator_user_id, idempotency_key) within the operation scope.
- Session is bound to one creator, video and immutable asset attempt.

**creator_upload_parts** (only if multipart staging is selected)
- `upload_session_id`, part number, byte range, actual size, checksum, object reference, receipt timestamp.
- unique (upload_session_id, part_number).
- reject overlapping/inconsistent ranges and replayed parts with conflicting bytes.
- If the chosen Supabase upload protocol does not need an application part table, do not create this relation merely for symmetry.

### 2.4 Processing jobs and transactional outbox

**private_media_jobs**
- `id`, `product`, `resource_type`, `resource_id`, `asset_id`.
- `job_type`, `state`: queued, leased, succeeded, retryable_failed, terminal_failed, cancelled.
- `idempotency_key`, `pipeline_version`, `expected_resource_version`.
- `attempt_count`, `max_attempts`, `next_attempt_at`.
- `lease_owner`, `lease_expires_at`, monotonically increasing `fencing_generation`.
- stable `error_code`; never store raw secrets or media content.
- created/updated/started/completed timestamps.
- unique idempotency key per logical operation.

**private_media_job_attempts**
- `id`, `job_id`, attempt number, worker build/version, lease/fencing generation.
- start/end timestamps, outcome, stable error code, safe diagnostic correlation ID.
- append-only attempt history; no tokens, signed URLs, object keys, raw filenames or media bytes.

**private_media_outbox**
- `id`, event type, aggregate type/id, aggregate version, payload schema version.
- minimal opaque identifiers and expected version only.
- `state`: pending, dispatched, dead_lettered; attempts, next_attempt_at, timestamps.
- unique deduplication key.
- Created in the same database transaction as the state change that requires asynchronous work.

The outbox dispatcher publishes to the selected durable queue and marks the event dispatched only after broker acknowledgement. A crash between broker acknowledgement and outbox update may cause duplicate delivery; consumers must deduplicate by job ID/idempotency key. A crash before broker acknowledgement leaves the outbox pending for retry. Do not rely on an in-memory queue for production work.

The exact queue product is deliberately undecided until hosting, cost, throughput and operational requirements are measured. Supabase Queues, an external broker or another durable queue may be evaluated later; no queue is selected or configured here.

### 2.5 Moderation and publication

**creator_media_reviews**
- `id`, `asset_id`, `video_id`, reviewer user/service identity.
- `decision`: approved, rejected, held, request_changes.
- stable reason category, restricted internal notes reference, creator-safe message.
- review policy/version, timestamp and superseded/reversal reference if an appeal workflow later permits a new decision.
- Append-only decision history; do not overwrite an earlier decision.

**creator_media_restrictions**
- resource ID, restriction state/reason, actor/case reference, effective timestamp.
- Server-side enforcement record for removal, rights hold or safety restriction.
- A restriction must be checked by the gateway and by workers before publication.

The current local mock has a simplified one-way approval/rejection gate. Production needs an actual secure reviewer media-viewing surface, role management, audit and appeal/escalation policy before moderator approval can be relied upon.

### 2.6 Playback and download authorization

**creator_playback_sessions**
- viewer, creator/library, video and immutable asset IDs.
- state, generation, created/last-authorized/idle-expiry/absolute-expiry/closed timestamps.
- server-side token hash or opaque session reference; never store or return a reusable storage URL.
- every GET, HEAD and Range request rechecks membership, video publication/restriction state, asset version and session binding.

**creator_download_grants** (only when downloads are implemented)
- viewer, creator, video and asset IDs; purpose; short expiry; revocation state.
- Separate from playback sessions.
- Download permission is off by default and checked on every GET/HEAD/Range request.
- Grants are invalidated on permission disablement, membership suspension/revocation, video removal or asset restriction.

**private_media_access_events**
- append-only allow/deny decisions with actor/resource/action/reason/status/correlation ID and timestamp.
- no bearer tokens, object keys, media bytes, full URLs, IP addresses or unnecessary user-agent data.
- Creator-scoped access to audit records; audit reads do not recursively generate unbounded audit events.

### 2.7 Separate View Once domain

Retain separate logical relations for:
- status cubes and clips;
- per-viewer claims with generation/fencing and completion;
- append-only claim events;
- private owner-directed replies.

Do not make a Creator Library membership record serve as a View Once claim, or vice versa. View Once clip expiry is set independently at publication plus twelve hours; a new clip never resets another clip's expiry. The six-clip and ten-second limits are server-enforced. View Once has no download grant.

## 3. Relationship map

```mermaid
erDiagram
  AUTH_USERS ||--o| CREATOR_LIBRARIES : owns
  CREATOR_LIBRARIES ||--o{ CREATOR_LIBRARY_VIDEOS : contains
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_MEDIA_ASSETS : versions
  CREATOR_MEDIA_ASSETS ||--o{ CREATOR_MEDIA_OUTPUTS : produces
  CREATOR_MEDIA_ASSETS ||--o{ PRIVATE_MEDIA_JOBS : processed_by
  CREATOR_UPLOAD_SESSIONS ||--o{ CREATOR_UPLOAD_PARTS : receives
  CREATOR_MEDIA_JOBS ||--o{ PRIVATE_MEDIA_JOB_ATTEMPTS : attempts
  PRIVATE_MEDIA_OUTBOX }o--|| PRIVATE_MEDIA_JOBS : dispatches
  CREATOR_MEDIA_ASSETS ||--o{ CREATOR_MEDIA_REVIEWS : reviewed
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_PLAYBACK_SESSIONS : played
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_DOWNLOAD_GRANTS : downloaded
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_MEDIA_RESTRICTIONS : restricted
  PRIVATE_MEDIA_OBJECTS ||--o{ CREATOR_MEDIA_OUTPUTS : stores
```

Conceptual only; exact FK shape and optional relationships require migration-level review. Existing Auth and profile relations are reused.

## 4. State transitions and ownership

| Transition | Authorized actor | Required atomic effects |
|---|---|---|
| Reserve upload | Authenticated library owner | Create upload session + asset attempt + quota reservation if quotas are later approved |
| Finalize upload | Session owner via API | Close writes, verify server-side bytes/hash, mark source immutable, enqueue validation via outbox |
| Lease job | Worker service | Compare-and-set queued/retryable state, increment fencing generation, set lease |
| Complete stage | Current lease holder only | Persist verified outputs and stage result against expected asset version/generation |
| Fail/retry | Current lease holder only | Store stable error, schedule bounded retry or terminal failure |
| Submit for review | Processing service | Require all technical outputs verified; create review item |
| Approve/reject/hold | Authorized reviewer | Append immutable decision; update current moderation projection transactionally |
| Publish | Creator API + server policy | Require approved review, verified rendition/poster, active creator/library, no restriction; atomically select asset version and publish |
| Remove/restrict | Owner or authorized safety workflow | Immediately deny access, bump resource version, revoke sessions/grants, enqueue cleanup |
| Delete objects | Cleanup worker | Recheck retention/legal hold, delete idempotently, record provider-confirmed result |

Client requests express intent; clients never submit trusted state names such as `validated`, `approved`, `published` or `deleted`.

## 5. Job orchestration protocol

### 5.1 Transactional creation

When an upload is finalized:
1. Lock or compare-and-set the upload session and associated asset version.
2. Verify the session is still active, creator ownership is current, and no cancellation/replacement won the race.
3. Record the server-confirmed source object reference, byte count and checksum.
4. Transition the asset/session to the accepted queued state.
5. Insert the first job and outbox event in the same DB transaction.
6. Commit. The dispatcher later publishes the outbox event.

If any database step fails, the transaction rolls back and no accepted job exists. If storage upload succeeded but finalization fails, the object remains private and is reconciled/cleaned by an expiry workflow.

### 5.2 Job envelope

Queue messages contain only:
- job ID;
- product and resource type/ID;
- asset ID;
- job type and pipeline version;
- expected resource version;
- fencing generation when assigned;
- schema version and trace/correlation ID.

Do not put user access tokens, service credentials, signed URLs, storage object keys, raw filenames, media bytes or unbounded metadata in queue payloads. Workers resolve private object references from server-side records after validating the job.

### 5.3 Lease and fencing

A worker claims a job atomically:
- only queued/retryable jobs whose `next_attempt_at` has arrived may be claimed;
- lease owner and expiry are recorded;
- fencing generation increments on each new lease;
- the worker periodically renews the lease while active;
- every write-back includes job ID, lease owner, fencing generation and expected resource version.

A stale worker whose lease expired or whose generation/version no longer matches must not commit outputs, advance lifecycle state, approve content or publish. If a worker cannot prove it still owns the current lease, it stops and leaves cleanup to reconciliation.

### 5.4 Idempotency and retries

Use deterministic idempotency keys scoped to asset version, pipeline version and stage. For object creation, use unique opaque output keys per job attempt or deterministic stage output IDs with conditional create; never overwrite a verified output from another generation.

Retry only transient failures with bounded exponential backoff and jitter. Invalid media, unsupported codecs, policy rejection and authorization failures are terminal or held states, not infinite retries. After retry exhaustion, dead-letter for operator review. A manual retry creates a new attempt while preserving history and the prior terminal reason.

### 5.5 Removal and stale work

Removal/restriction increments the asset/video version and marks the resource inaccessible in the same transaction that inserts cleanup outbox events. Before each expensive or externally visible stage, the worker re-reads current state and verifies expected version, restriction state and fencing generation. Before publication, repeat the check inside the publication transaction. A late worker cannot revive a removed asset.

Object deletion is asynchronous and idempotent. A failed delete remains pending with a safe error code and retry schedule. Never mark bytes deleted until the provider confirms deletion or a separately defined reconciliation policy proves absence.

## 6. Processing job catalogue

| Job type | Trigger | Success result | Failure handling |
|---|---|---|---|
| `finalize_upload` | Creator finalizes | Immutable quarantined source + checksum | Keep private; retry transient storage errors |
| `probe_source` | Upload finalized | Verified container/stream metadata | Reject invalid media; hold inconclusive results |
| `scan_source` | Probe passed | Scan result/version | Hold scanner outage or ambiguous result |
| `transcode_playback` | Technical admission passed | New private rendition | Retry infrastructure failure; reject deterministic decode failure |
| `verify_output` | Transcode complete | Verified rendition checksum/metadata | Do not publish; retry bounded or fail |
| `generate_thumbnail` | Valid source/rendition | Verified private poster/thumbnail | Retry; publication blocked if required poster absent |
| `submit_moderation` | All required technical stages pass | Review item available | Retry transactionally; no automatic approval |
| `publish_asset` | Creator requests publication | Atomic current asset selection + published state | Fail closed if any gate/version changed |
| `remove_asset` | Removal/restriction | New access denied + cleanup queued | Access denial remains; retry byte cleanup |
| `cleanup_staging` | Upload expiry/cancel or successful retention point | Staging objects deleted | Retry; reconcile orphaned objects |
| `reconcile_storage` | Scheduled/operational trigger | DB/object inventory discrepancies recorded | Alert; never auto-publish missing/unverified assets |

View Once may reuse low-level storage and worker primitives, but its own clip validation/publication/expiry/claim semantics remain separate. Do not use creator membership jobs for View Once.

## 7. API boundary aligned to the model

Proposed application API shape (not deployed endpoints):
- `POST /v1/creator-library/uploads` — reserve upload for one creator video.
- `GET /v1/creator-library/uploads/{upload_id}` — authoritative progress/state.
- `PUT /v1/creator-library/uploads/{upload_id}/parts/{part_number}` — only if multipart protocol selected.
- `POST /v1/creator-library/uploads/{upload_id}/finalize` — close upload and enqueue processing.
- `DELETE /v1/creator-library/uploads/{upload_id}` — cancel and queue staging cleanup.
- `GET /v1/creator-library/videos/{video_id}/processing` — owner-only safe status projection.
- `POST /v1/creator-library/videos/{video_id}/publish` — owner request; server enforces all gates.
- `DELETE /v1/creator-library/videos/{video_id}` — immediate access revocation and asynchronous deletion.
- Moderator review endpoints remain in a separately authorized moderation API, not creator-facing catalogue APIs.

Creator status responses may show stage labels and safe actionable reason codes. They must not expose worker hostnames, raw exception text, queue internals, object references, checksums if unnecessary, storage paths or reviewer confidential notes.

## 8. Supabase-specific security and implementation notes

- Keep internal control-plane tables in a non-exposed schema where practical. Do not grant `anon` or ordinary `authenticated` direct access to job, outbox, object-reference, review-evidence or worker tables.
- Use RLS as defense in depth on exposed tables; `TO authenticated` alone is not authorization. Ownership and creator-scoped entitlement predicates are required.
- Do not use user-editable `user_metadata` for moderator, creator-owner or worker authorization.
- Never put service-role/secret keys in React, public environment variables, queue messages or client logs.
- Storage policies must prevent public reads and prevent clients from choosing arbitrary object keys. Upload grants, if used, must be narrow, short-lived and session-bound.
- Avoid privileged `SECURITY DEFINER` functions unless reviewed as strictly necessary; keep any such function outside exposed schemas, explicitly authorize the caller and review execute grants.
- Do not assume an Edge Function is suitable for long-running video probing/transcoding. Use a dedicated isolated worker when approved.
- Every playback and Range request must be authorized by the application gateway. A storage object URL is never the product authorization boundary.

## 9. Reconciliation and operational repair

Scheduled/operational reconciliation must identify:
- upload sessions expired with staging objects remaining;
- storage objects without a live database reference;
- database object references whose storage object is missing;
- assets stuck between processing states;
- jobs with expired leases;
- outbox events not dispatched within an agreed threshold;
- duplicate job deliveries or conflicting outputs;
- videos marked published without all required verified outputs and approved review;
- removed assets with active sessions/grants or pending objects;
- quota discrepancies, if quotas are later approved.

Reconciliation records findings and emits safe repair jobs. It must not silently publish, restore, or broaden access. All operator repair actions are authenticated, narrowly scoped and audited.

## 10. Decisions intentionally left open

Do not invent values or select infrastructure without evidence:
- exact table names and physical FK layout;
- upload protocol/chunk sizes and maximum source size/duration;
- queue product and worker hosting;
- lease duration, heartbeat interval, retry count/backoff and dead-letter retention;
- media profile, output size and processing concurrency;
- storage retention windows and legal-hold handling;
- moderation roles, review playback and appeal process;
- creator membership entitlement persistence and future billing lifecycle;
- quota limits and whether quotas are required for initial release.

The current zero-budget stage remains documentation-only. Do not create a project, branch, bucket, migration, queue, worker, gateway or paid resource. Do not run tests until the owner explicitly reopens testing.

## 11. Required order before SQL or implementation

1. Reconcile this logical model against the live schema and every staged migration/PR.
2. Resolve relation ownership, private schema exposure, FK deletion behavior and existing-table reuse.
3. Approve upload limits, media profile and retention.
4. Approve isolated environment and cost ceiling; do not use the live app project for PoC.
5. Prove the chosen storage upload/Range behavior and worker/gateway design in an approved isolated environment.
6. Review RLS, Storage policies, role grants, worker identity and gateway authorization.
7. Design migration ordering, rollback, data retention and cleanup reconciliation.
8. Obtain explicit approval before creating/applying any migration, bucket, queue, worker, gateway or production change.

Until then, this document is a proposed contract only.
