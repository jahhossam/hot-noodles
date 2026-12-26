# Production persistence inventory

## Scope and evidence

This inventory is based on the current gateway mock implementation, repository modules, and migrations on feature/view-once-production-gateway. It describes what is present in code; it is not evidence that hosted migrations or policies have been applied to the live Supabase project.

The local HTTP entry point is private-media-local-poc/src/server.js. It remains a test/local mock and is not a production gateway.

## Current persistence map

| Domain / state | Current implementation | Production assessment | Required next work |
|---|---|---|---|
| Creator memberships | PostgresAccessRepository backed by private_media.creator_memberships; in-memory repository remains available | PostgreSQL path exists; runtime selection still controlled by mock configuration | Production bootstrap must require PostgreSQL mode and a dedicated least-privilege login; no in-memory fallback |
| Creator Library playback sessions | PostgresAccessRepository backed by private_media.playback_sessions | Durable repository methods cover create, authorize, touch, rotate and revoke | Preserve existing semantics; add production integration and multi-instance tests |
| View Once statuses, clips, claims and private replies | PostgresViewOnceRepository; migrations create private_media.view_once_statuses, view_once_clips, view_once_claims, view_once_replies | Durable repository and RLS policies exist; local in-memory implementation remains for tests | Require PostgreSQL implementation in production; verify role/policy behavior against hosted project before release |
| View Once upload sessions and rights attestation | PostgresViewOnceRepository; private_media.view_once_upload_sessions | Durable owner-scoped CRUD/state transitions exist | Use repository as the only source of truth; do not let process-local upload-session cache override it |
| View Once processing queue | Dedicated PostgreSQL queue and processing repository | Durable queue, leases and completion fencing exist | Run only as separately provisioned worker with dedicated role |
| View Once technical validation | Dedicated PostgreSQL validation queue/repository | Durable queue and validation transition exist | Keep separate worker identity and runtime; add actual hosted policy integration test |
| View Once upload cleanup | Dedicated PostgreSQL cleanup queue/repository | Durable cleanup queue and lease fencing exist | Separate cleanup worker and narrowly scoped Storage token remain mandatory |
| View Once moderator approval | PostgreSQL repository methods and moderator SQL functions/policies | Durable decision path exists for View Once submissions | Production identity must be checked against database moderator authorization; do not rely on mock actor strings |
| Creator Library assets and catalogue | Mock assets/catalogue/profiles are fixture maps. The existing application already has public.media_objects, public.posts and public.profiles; React reads post_feed and profile tables, while Supabase media-finalize/media-url/media-cleanup functions read/write media_objects and cleanup checks posts references | Canonical media metadata and post relationships exist in the application schema, but the mock Creator Library catalogue is not yet mapped to them | Inspect the complete posts/media/profile schema and define an adapter to the canonical records; do not create a parallel asset registry |
| Generic/legacy upload sessions | uploadSessions Map in server.js | Process-local; restart loses state | Replace with durable upload-session repository or retire legacy route in favor of the established durable upload path |
| Download grants | downloadGrants Map in server.js | Process-local, single-instance only; grants disappear on restart | Add durable, owner/viewer/asset-bound grants with atomic expiry/revocation, or replace with a short-lived database-backed authorization primitive |
| Access audit events | accessAudit array and process-local sequence counter | Explicitly documented by route as local-only; capped at 5,000 events and lost on restart | Add append-only durable audit table, DB-generated ordering/cursor, retention policy and least-privilege insert/select access |
| User reports and report review history | reports Map in server.js | Entire report lifecycle is process-local; duplicate checks and moderator review are not concurrency-safe across instances | Add durable reports and review-history tables, uniqueness for one open report per reporter/asset, transactional status transitions and moderator authorization |
| Fixture identities, memberships, profiles, assets, catalogue | fixtures.js maps/arrays and demo auth stub | Test fixtures only; must never initialize production data | Keep isolated from production module graph and reject demo headers/fixture imports in production startup |
| Process-local status lookup/cache | viewOnceStatuses Map | Needed only by in-memory seed/demo path; PostgreSQL upload creation already stores status ID in durable session | Remove from production path; status lookup/creation must be transactional in repository |

## Route-to-repository coverage

### Already represented by durable repository modules

- Creator Library membership and playback-session authorization: PostgresAccessRepository.
- View Once status/clip/claim/reply operations and upload session lifecycle: PostgresViewOnceRepository.
- Processing jobs and atomic processing completion: PostgresViewOnceProcessingRepository plus view-once-job-queue.js.
- Technical validation jobs and completion: PostgresViewOnceValidationQueue and PostgresViewOnceValidationRepository.
- Expired staging cleanup: PostgresViewOnceUploadCleanupQueue.
- Moderator approval and moderator provisioning audit: SQL functions/tables and the View Once repository.

### Not yet backed by durable application repositories

- POST /api/uploads legacy Creator Library upload session creation and its uploadSessions map.
- Creator Library asset metadata/catalogue and profile lookup currently served from fixture collections.
- Download authorization issue/read/revoke routes backed by downloadGrants.
- Creator Library access-audit reads backed by the accessAudit array.
- Report submission, reporter status, moderator queue, report detail and review routes backed by reports.

### Important boundary

View Once routes are further along than Creator Library routes. The durable View Once repository must be the source of truth for View Once sessions, assets, claims, replies and moderation state. The in-memory assetById map may still supply local fixtures and some current Creator Library behavior; it is not an acceptable production source of truth.

The access repository currently persists membership and playback sessions, not the complete Creator Library asset catalogue, download grants, reports or audit trail. Do not infer broader persistence from the existence of PostgresAccessRepository.

## Required schema/repository work before production gateway route migration

1. Reports: create a durable report table and append-only review-history table. Enforce one open report per reporter and asset with a partial unique index. Make moderator transitions transactional and prevent reporter reads from exposing internal notes or reviewer-only fields.
2. Access audit: create an append-only event table with a database-generated monotonic cursor or stable occurred_at plus id cursor. Restrict gateway writes to INSERT and creator reads to owner-scoped SELECT. Define retention explicitly; do not silently truncate the newest events in process memory.
3. Download grants: create a durable grant table with actor, creator, asset, purpose, expiry, state and revocation timestamps. Ensure every delivery rechecks the grant and current asset/download permission. Prefer one-time/atomic consumption if product semantics permit.
4. Creator Library catalogue/assets: the existing application schema already includes public.media_objects, public.posts and public.profiles. Existing Edge Functions register media in media_objects, resolve media by media_id, and protect deletion by checking references from posts; the React app reads post_feed and profiles. Inspect the full schema and confirm whether Creator Library videos should map to these same records before writing an adapter. Do not create a parallel asset registry or assume the mock catalogue maps one-to-one.
5. Legacy upload route: determine whether the old whole-body upload endpoint is still required. If retained, move its session and state transitions to durable storage; otherwise explicitly retire it only after client usage is checked. Do not increase the in-memory body cap as a production solution.
6. Production bootstrap: make PostgreSQL repositories mandatory, use separate database roles per runtime, reject fixture/demo auth, fail startup on missing config, and expose readiness only after database/auth dependencies are checked.

## Sequencing recommendation

1. Preserve the View Once durable route family and add production-only repository wiring.
2. Identify the canonical Creator Library schema and implement its repository without changing UI behavior.
3. Add durable download grants and access audit.
4. Add durable reports/review history and moderator authorization.
5. Only then port the remaining HTTP routes into the independent production service and run cross-instance/hosted integration tests.

No migration in this inventory has been applied to hosted Supabase. No production gateway, worker, or deployment has been started.


## Existing application media schema discovery

A follow-up inspection of the existing Supabase Edge Functions and React data hooks confirmed that the application already uses:

- public.media_objects as the canonical registered-media metadata table. The existing media-finalize function inserts/reads it; media-url reads its bucket/object/status fields; media-cleanup deletes a record only after a database cleanup claim.
- public.posts as the relationship that keeps registered media referenced. The media-cleanup migration installs a trigger to require ready media and its cleanup function checks for post references while holding the relevant row lock.
- public.profiles for profile identity and presentation; the React member-profile hook reads public.profiles and post_feed, with post_feed exposing post media_id and post metadata.

This narrows the remaining investigation: Creator Library's mock asset/catalogue model must be mapped against the actual columns, constraints, RLS policies and lifecycle semantics of these existing tables. The evidence does not yet establish that every Creator Library video lifecycle field belongs directly on media_objects or that a separate library relation is unnecessary. The next implementation must preserve the existing public media/post cleanup and ownership invariants rather than creating duplicate media records.


## Durable Creator Library access state added in this branch

The next isolated persistence increment adds:

- `private_media.creator_library_download_grants`: durable short-lived grants bound to viewer, creator and opaque asset ID, with expiry and revocation state.
- `private_media.creator_library_access_audit`: append-only access decisions with a database-generated cursor, actor/creator/asset references, action, decision, reason code, HTTP status and range-request flag.
- `PostgresCreatorLibraryAccessRepository`: create/read/expire/revoke download grants, append audit events and paginate creator-scoped audit history.
- PostgreSQL migration CI coverage for the new RLS tables and role ACLs. The gateway receives SELECT/INSERT/UPDATE on grants and SELECT/INSERT on audit; it receives no UPDATE or DELETE on audit.

These components are not yet wired into the local HTTP routes or production gateway. The migration is versioned in the branch and included in the isolated clean-PostgreSQL migration script; this does not apply it to hosted Supabase.

## Creator Library media mapping remains an explicit blocker

The existing `media-finalize` Edge Function only accepts image MIME types and registers them in `public.media_objects`. The local Creator Library fixture, by contrast, represents video assets with duration, title, description, publication state and thumbnail object key. The available repository does not yet include the original DDL for the canonical `public.media_objects` and `public.posts` tables, nor does it show a production Creator Library video-ingest lifecycle.

Therefore the new grants and audit use an opaque `asset_id` and intentionally do not create a competing media catalogue or pretend that an image-registration row is already a complete Creator Library video record. Before the catalogue adapter is implemented, the canonical video schema and storage lifecycle must be inspected or recovered from the authoritative database migrations. This is a deliberate compatibility and data-integrity gate, not a reason to invent a parallel asset table.


## Read-only inspection of the connected Hot-noodles Supabase project

Inspected the connected Hot-noodles project directly on 2026-12-25 using read-only schema queries. No SQL writes, migrations, bucket changes or policy changes were performed.

### Confirmed canonical schema

- `public.media_objects` has: `id`, `owner_id`, `storage_provider`, `storage_account_ref`, `storage_project_ref`, `bucket_name`, `object_key`, `mime_type`, `size_bytes`, `checksum_sha256`, `status`, `created_at`, and `storage_connection_id`.
- Its live status constraint allows `uploading`, `ready`, `moving`, `missing`, and `deleted`. It has a unique constraint on storage provider/project/bucket/object key.
- `public.posts` has a required `room_id`, owner, media reference, caption, visibility, boost fields, status and publication timestamps. Its foreign key points to `public.rooms`; its insert/update policies also require a room owned by the actor.
- The existing media finalizer accepts image MIME types only. It validates image signatures and registers image rows in `media_objects`; it is not a Creator Library video-ingest endpoint.
- The current `media_objects` policies bind direct Supabase uploads/registration to the existing `private-media` bucket and the user's own object-key prefix (or an active external storage connection).
- The current Storage buckets are `private-media` (non-public) and `profile-avatars` (public). The `private-media` bucket has Storage read policies for owners and for eligible published/unlocked post media. It is therefore not an appropriate default quarantine/output bucket for a separate member-only Creator Library video pipeline without a separately designed access boundary.

### Integration decision

Do not model Creator Library videos as `public.posts`: that table is coupled to `rooms`, which is outside the approved individual-account product model. Do not point Creator Library playback at the existing `private-media` bucket and assume bucket privacy alone is sufficient; its Storage policies include post-viewer access paths.

The existing `media_objects` table is generic enough to hold media-location metadata, but its current finalization, status lifecycle, RLS and Storage path rules are built around the existing image/post flow. The live schema does not contain Creator Library fields such as title, description, duration, thumbnail reference, moderation state or member-publication state.

The safe next design step is a dedicated Creator Library video-ingest and storage boundary, with a deliberate relationship to canonical media metadata only after its lifecycle and cleanup semantics are specified. Keep catalogue metadata, processing state, moderation state and membership publication rules separate from the existing post/room model. Do not create or apply that schema until the mapping and ownership/cleanup contract are reviewed.

### Hosted-state boundary

The new `private_media` migrations in this Git branch have not been applied to the connected hosted project. This read-only inspection does not change that status.


## Creator Library video pipeline design

A dedicated design contract now exists at [creator-library-video-pipeline-architecture.md](./creator-library-video-pipeline-architecture.md). It defines a separate TUS staging bucket, private processed-media bucket, creator catalogue relation linked to canonical `public.media_objects`, durable upload/processing state, a long-form processing profile separate from View Once, entitlement-aware delivery, and explicit acceptance tests.

This is a design artifact only. No Creator Library migration, bucket, policy, worker, gateway route or production deployment has been created or applied. The next code increment should freeze the existing Creator Library React/HTTP contract and then implement the exact SQL/repository layer against disposable PostgreSQL before touching hosted Supabase.
