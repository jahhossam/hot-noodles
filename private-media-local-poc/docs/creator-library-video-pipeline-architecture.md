# Creator Library video pipeline architecture

**Status:** design decision plus branch-only implementation contract. Product migrations, a private staging-bucket policy, the scoped TUS provider and dependency-injected upload routes exist in the branch. Nothing has been applied to hosted Supabase, and no production gateway, worker or deployment is active.

**Current implementation status (2026-12-26):** The durable upload-session, processing-job and catalogue schema is implemented in migration `20261226200000_creator_library_video_pipeline.sql`, with the PostgreSQL repository in `private-media-local-poc/src/postgres-creator-library-video-repository.js`. Upload completion now persists the server-observed `uploaded_sha256` separately from the optional client-declared expected checksum. A processing worker can load staging metadata and the verified digest only while presenting the exact active job ID, lease token and unexpired lease. The dependency-injected upload HTTP contract is in `creator-library-upload-http.js`. The direct TUS provider is in `creator-library-tus-upload-provider.js`; browser requests use the creator's own Supabase Auth JWT. Migration `20261226210000_creator_library_tus_storage_rls.sql` creates the private staging bucket and restricts Storage access to the authenticated creator's exact active, unexpired session key. Migration `20261226205000_creator_library_storage_worker.sql` adds a separate non-login, SELECT-only Storage role and an exact-session helper. `creator-library-storage-verifier.js` streams staged bytes through bounded size and SHA-256 verification. Cancellation, expiry sweeps and a separate lease-fenced cleanup queue/worker are implemented; the actual exact-object Storage DELETE path passed disposable local Supabase integration run [51943061495](https://github.com/jahhossam/hot-noodles/actions/runs/51943061495), including wrong-lease and expired-lease denial. Migration `20261226240000_creator_library_processing_storage.sql` now creates a private final-media bucket and a separate processing Storage capability. That role can read only the current job's staging source and create/read only deterministic final video/poster paths while its database lease is active; it has no UPDATE or DELETE capability, and authenticated members cannot read final objects directly. The new live processing Storage smoke test passed in [run 51944707546](https://github.com/jahhossam/hot-noodles/actions/runs/51944707546), including source read, final MP4 create/read, stale-lease and wrong-job denial, member-access denial, and no-delete enforcement. The independent production HTTP service is implemented in `creator-library-production-server.js` and started by `npm run creator-library:gateway`. It mounts authenticated upload, completion and cancellation routes, uses durable PostgreSQL state, and enforces exact Origin, health/readiness and dedicated database-login checks. All work remains branch-only. The long-form processing worker, final `public.media_objects` registration path, technical validation, malware/parser screening, moderation and rights approval, and React Creator Library client remain outstanding. No hosted migration, bucket or policy has been applied; no production gateway or worker is running.


**Production gateway bootstrap:** Configure `CREATOR_LIBRARY_DATABASE_URL` with a dedicated backend LOGIN role that is a member of `private_media_gateway`, and is `NOINHERIT NOBYPASSRLS NOSUPERUSER`. The service rejects `postgres`, `service_role`, `supabase_admin` and `authenticator` as database login names, requires TLS for remote PostgreSQL, and verifies the login's role membership before listening. Configure `CREATOR_LIBRARY_PUBLIC_ORIGIN` to the exact HTTPS frontend origin; `CREATOR_LIBRARY_HOST` defaults to loopback and `CREATOR_LIBRARY_PORT` defaults to 4180. Start with `npm run creator-library:gateway`. The database login role and its password must be provisioned out-of-band; do not store them in migrations or source control.

**Storage verifier configuration:** The production gateway must receive `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, plus `SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SUBJECT` (a dedicated UUID subject) and a signing key. Prefer `SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SIGNING_JWK` containing the imported ES256 P-256 private JWK; `SUPABASE_LEGACY_JWT_SECRET` is accepted only for a legacy HS256 Supabase project. Do not place these signing credentials in browser variables or return them to the client. The token issuer hard-caps worker JWT lifetime at 60 seconds and supports only exact-object `select` requests.
\n\n## Product boundary

Creator Library is a private, individual-creator video library for that creator's entitled members. It is not a room, group, shared account, or chat feature. A creator owns the catalogue and controls publication and whether downloads are enabled. Members may stream only while their membership and the asset's publication state allow access. A download is a separate explicit permission and is never implied by stream access.

Keep this pipeline separate from View Once. View Once has a strict 10-second source cap and a one-view claim lifecycle. Creator Library assets can be long-form (the local fixture is 420 seconds), are reusable while published, and need a distinct processing profile, queue, moderation lifecycle and delivery authorization. Do not reuse View Once's 10-second validation profile or its upload/session tables.

## Verified existing application constraints

The connected Hot-noodles Supabase project was inspected read-only on 2026-12-25:

- `public.media_objects` is the existing generic media-location registry. It records owner, provider/project, bucket, object key, MIME type, byte size, SHA-256, status and optional storage connection.
- Its current status constraint is `uploading | ready | moving | missing | deleted`.
- The current `media-finalize` Edge Function validates image MIME/signatures; it is not a video ingest path.
- Existing `public.posts` requires a `room_id` and its policies are room-owner based. The product has explicitly excluded rooms/groups, so Creator Library catalogue entries must not be represented as posts.
- The existing `private-media` bucket has policies for owner media and eligible published/unlocked post media. It is not the isolated Creator Library delivery boundary.
- The current media owner policies expect the `private-media` bucket and owner-prefixed object paths. They will need a reviewed, narrowly-scoped extension if Creator Library final media is registered in `media_objects`.

No hosted schema or Storage setting was changed during this inspection.

## Architecture decision

Use the existing `public.media_objects` table as the canonical registry for final, processed media objects. Add a Creator Library catalogue relation for product metadata and lifecycle; this is not a second storage-object registry.

Use two new private Storage buckets with separate responsibilities:

1. `creator-library-staging`: browser TUS uploads only. Objects are server-session-owned, owner-prefixed, short-lived and never delivered to members.
2. `creator-library-private`: worker-created final video renditions and poster/thumbnail objects. No public access, no browser member direct access, and no signed URLs.

Do not use `private-media` for either bucket. Do not expose staging paths or final object paths to members.

The catalogue relation references `media_objects.id` for the final video and optional poster. It carries only Creator Library product metadata and publication controls. This preserves one canonical row per final Storage object while avoiding the room-coupled `posts` table.

## Proposed durable records

Names and columns below are design-level contracts; they are not migrations yet. Exact SQL types, FK actions, constraints, indexes, grants and RLS must be reviewed before implementation.

### Upload session

`private_media.creator_library_upload_sessions`

- id, creator_id, created_by
- staging_bucket, staging_object_key (server-generated; never client-supplied)
- expected_content_type, expected_size_bytes, expected_sha256 (optional until completion)
- state: `created | uploading | uploaded | processing | processed | rejected | cancelled | expired`
- expires_at, created_at, updated_at
- failure_code (normalized; no raw parser output)

One session can create at most one asset. Completion is idempotent. State transitions are conditional and transactionally fenced; an expired or cancelled session cannot be revived by a late upload callback.

### Processing job

`private_media.creator_library_processing_jobs`

- id, upload_session_id unique, state, attempts, max_attempts
- available_at, lease_token, lease_expires_at, heartbeat_at
- last_error_code, created_at, updated_at, completed_at

Use `FOR UPDATE SKIP LOCKED`, random lease tokens, heartbeats, bounded retries and lease-fenced completion. A stale worker must not publish or overwrite output after losing its lease.

### Catalogue entry

`private_media.creator_library_assets`

- id, creator_id
- video_media_id references `public.media_objects(id)`, unique
- poster_media_id references `public.media_objects(id)`, nullable
- title, description, duration_seconds
- lifecycle: `draft | pending_review | published | rejected | archived | removed`
- downloads_enabled boolean (default false)
- published_at, created_at, updated_at, removed_at
- moderation decision/reviewer/time fields, with review history stored append-only

The catalogue is not public. Creator reads/writes are owner-scoped. Member catalogue reads must go through a server authorization query that checks active membership and published lifecycle. Do not expose internal moderation notes to creators or members unless a separately defined response explicitly permits them.

### Access and audit

Continue using the already-added durable `creator_library_download_grants` and append-only `creator_library_access_audit` tables. Every stream or download authorization must re-check current membership, current asset state, creator ownership, grant expiry/revocation and download permission. A previously issued grant must not preserve access after membership suspension/revocation or asset removal.

## Upload and processing lifecycle

1. **Create:** authenticated creator requests an upload. Gateway verifies the creator account and library eligibility, validates metadata and a bounded size/content-type policy, creates the durable upload session, and generates the staging object key. The client never chooses bucket or key.
2. **Transfer:** browser uses TUS against the private staging bucket. RLS restricts upload to the exact owner/session prefix and session expiry. No public read. Gateway does not buffer large bodies.
3. **Complete:** gateway checks actual object existence, byte count, content type and SHA-256 using server-observed Storage metadata/bytes. It atomically marks the session uploaded and enqueues one processing job. Client-provided size/hash are expectations, not evidence.
4. **Process:** isolated worker claims the job, downloads only the session's staging object using a short-lived exact-object Storage token, and processes in a bounded temporary workspace.
5. **Technical validation:** probe container and streams; enforce duration, dimensions, frame rate, codec and output-size limits; reject malformed, multi-video, unexpected data or unsupported streams; transcode to a controlled MP4 profile; generate a poster; decode the entire output; calculate SHA-256 and byte counts. The Creator Library profile is separately configured and must not inherit View Once's 10-second limit.
6. **Register output:** worker uploads final rendition and poster to deterministic keys in `creator-library-private` using create-only operations. It registers each final object once in `public.media_objects` with owner, bucket/key, MIME, size, checksum and `ready` state. Retry reconciles exact byte count and SHA-256; conflicting objects are never overwritten.
7. **Catalogue draft:** in one transaction, lease-fenced completion links the registered media IDs to a draft catalogue record and marks the processing job complete. This does not publish the asset.
8. **Review/publication:** creator rights attestation and required independent moderation are recorded separately. Publication is a fail-closed database transition requiring processing complete, technical validation, rights attestation and moderator approval. No browser or ordinary gateway request can bypass the gate.
9. **Cleanup:** staging objects are deleted by a separate cleanup worker after successful registration or expiry/rejection. Cleanup is idempotent and lease-fenced. Final media deletion is a separate owner-removal workflow that checks references and active delivery grants before removing catalogue/media records and Storage objects.

## Delivery and entitlement checks

- All member video and poster delivery goes through authenticated same-origin gateway endpoints.
- Verify Supabase access token and resolve immutable Auth user ID; never accept client-supplied member/creator IDs as authority.
- On every request, verify asset is published and not removed, membership is active and unexpired, creator/library is enabled, and requested rendition belongs to that asset.
- For downloads, additionally require `downloads_enabled = true` and a valid, unexpired, unrevoked viewer/creator/asset-bound download grant.
- Stream and download authorization are separate audit actions. Log allow/deny reason codes, response status and range-request metadata without logging tokens or media bytes.
- Use short-lived exact-object Storage JWTs minted server-side. No service-role key in browser, no Storage JWT in browser, no signed URLs, no public bucket and no raw object path in API responses.
- Support byte ranges with strict range parsing, bounded response size, private/no-store caching, safe content disposition and request timeouts. Re-check authorization before opening the Storage object; do not let a cached grant authorize future requests.

## Processing profile and resource controls

Do not copy View Once's 10-second cap. Define Creator Library limits as explicit configuration after product policy is approved. Before enabling production uploads, set and test at least:

- maximum source bytes and maximum duration;
- allowed input container/codecs and maximum stream count;
- maximum width, height, total pixels and frame rate;
- output codec, profile, resolution ladder and poster dimensions;
- maximum output bytes and total transcode wall-clock;
- worker CPU, memory, temporary-disk, process-count and concurrency limits;
- pinned patched FFmpeg/FFprobe versions, non-root runtime, read-only source, isolated temporary directory and restricted network egress.

Technical checks do not establish consent, copyright ownership or legality. Malware/parser screening, creator rights attestation, reporting and independent moderation remain distinct controls.

## Required migrations and role boundaries

Branch migrations now define upload sessions, processing jobs, catalogue metadata, download grants, access audit and report history. The TUS migration provisions a private staging bucket and exact-session Storage policies. The separate final-media bucket and narrowly scoped `public.media_objects` registration policies remain future work; do not broaden the existing `private-media` policies.

Use separate identities:
- gateway: create/read/update owned sessions and catalogue; enqueue jobs; issue access decisions; append audit events;
- processing worker: claim/heartbeat/complete processing jobs; read only staging objects and create only final video/poster objects;
- cleanup worker: delete only expired/completed staging objects under a cleanup lease;
- moderator: explicit authorization checked by the database transition, not a client-supplied role flag.

Use `NOLOGIN NOINHERIT NOBYPASSRLS` capability roles with exact table/column grants and restrictive Storage policies. Never give the gateway service-role access. Hosted role and Storage behavior must be tested against the connected project before deployment.

## Acceptance tests before route integration

- TUS session is creator-bound, key is server-generated, expired sessions reject late completion, and duplicate completion enqueues exactly one job.
- Wrong owner, wrong bucket/key, wrong size, wrong checksum, unsupported MIME, missing object and malformed MP4 are rejected.
- Long-form valid video is accepted under the Creator Library profile while the View Once 10-second rule remains unchanged.
- Oversized duration/dimensions/frame rate/output, unexpected streams, decode failure and resource timeout fail closed.
- Worker lease expiry/reclaim prevents stale worker completion; retries reconcile deterministic outputs without overwrite.
- Worker cannot publish, change rights attestation, or approve moderation.
- Catalogue and media object ownership cannot diverge; one media object cannot be attached to two catalogue assets.
- Members cannot enumerate unpublished/draft/rejected/removed assets, access another creator's assets, or read staging objects.
- Membership expiry/suspension/revocation and asset removal deny the next stream/download request, including an existing grant.
- Streaming works with valid single and bounded multi-range requests; malformed or excessive ranges are rejected.
- Download is denied unless both downloads are enabled and a valid grant exists.
- Audit is append-only and records both allowed and denied decisions without secrets.
- Cleanup never deletes final objects or objects referenced by a live catalogue asset.
- Existing image/post upload, feed, profile, likes and View Once regression suites remain green.

## Implementation order

1. Freeze Creator Library HTTP/client contract and identify all existing routes/UI callers.
2. Write and review exact SQL migration and RLS/Storage policy design; no hosted application yet.
3. Implement PostgreSQL repositories and local PostgreSQL integration tests.
4. Implement isolated Creator Library upload/processing/cleanup workers with synthetic and real media fixtures.
5. Implement production gateway routes and Auth/entitlement checks.
6. Add cross-instance, Storage-policy and React regression tests.
7. Only after explicit authorization: apply hosted migrations/policies, provision separate workers/gateway, and enable limited production traffic.

## Explicit non-goals

- No rooms, groups, group spaces, shared accounts or chatrooms.
- No use of `public.posts` as Creator Library catalogue.
- No use of the existing View Once 10-second processor for long-form videos.
- No public Storage bucket, signed URL delivery, service-role browser access or client-selected object keys.
- No production deployment, hosted migration, bucket creation or worker startup as part of this design increment.


## Branch implementation status (2026-12-26)

A branch-only first database implementation now exists in
`supabase/migrations/20261226200000_creator_library_video_pipeline.sql`
and `private-media-local-poc/src/postgres-creator-library-video-repository.js`.

The migration adds durable upload sessions, a dedicated processing queue, and
catalogue metadata referencing the canonical `public.media_objects` table.
It does not add a second storage-object registry. Upload and final-media bucket
names are constrained to separate private buckets. The asset insert trigger
checks that the final video and optional poster media rows are ready, belong to
the same creator, use Supabase Storage, and point to the dedicated private
final-media bucket.

The repository currently implements:
- creator-bound upload session creation and lookup;
- verified upload completion using expected byte count and SHA-256;
- atomic transition to processing plus queue insertion;
- worker claiming with `FOR UPDATE SKIP LOCKED`, bounded leases and lease tokens;
- lease heartbeat, retry scheduling and dead-letter handling;
- atomic asset registration, upload completion and job completion under the
  current lease fence.

The worker role is NOLOGIN/NOINHERIT/NOBYPASSRLS and receives column-scoped
queue/session updates plus draft-asset insertion only. It cannot update
moderation decisions or publish catalogue assets. Gateway updates cannot
directly approve moderation or publish/reject/remove assets. Creator lifecycle
changes are limited to requesting review or archiving.

The repository has focused unit tests. CI is still required to verify the
latest commits, including the disposable PostgreSQL migration test and the
broader local gateway suite. These files are not wired to production HTTP
routes, no TUS bucket or final-media bucket has been created, and no hosted
migration or Storage policy has been applied. Do not use this implementation
for production uploads until the route integration, direct TUS transport,
hosted Storage policy verification, worker runtime and moderation/rights gates
are complete.
