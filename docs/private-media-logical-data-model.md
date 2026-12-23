> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

> **Current data-model and orchestration contract — 2026-12-23:** For the Supabase-private-Storage architecture, use [Private Media — Production Data Model and Job Orchestration Contract](private-media-production-data-model-and-job-orchestration.md) as the current reference for Creator Library storage objects, upload sessions, processing assets/outputs, durable jobs, transactional outbox, worker leases/fencing, moderation and publication. This document supersedes conflicting Telegram-origin entities and Telegram transfer jobs in older proposals. The older material below is retained as historical context; do not implement superseded Telegram-specific details. No schema, queue, worker, bucket or production change is authorized.

# Hot-noodles Private Media — Logical Data Model and Schema Dependency Map

**Status:** Proposed logical schema; not SQL and not production-approved  
**Date:** 2026-12-23  
**Scope:** View Once status media and exclusive-member creator video library  
**Related:** private-media-authorization-matrix.md, private-media-security-threat-model.md, phase-7-creator-library-architecture-dependency-audit.md

This document turns the authorization matrix into a provider-neutral logical data model. It defines entities, relationships, integrity rules, indexes and access boundaries to guide a later reviewed migration design.

**No database objects are created or changed by this document.** It is not executable SQL. No payment, checkout, wallet, credit, creator earnings or payout schema is designed here; those systems remain deferred until the final business-systems phase.

## 1. Design rules

- Reuse existing Supabase Auth users and profiles; do not create a second identity system.
- Keep View Once and creator-library media in separate domains and storage origins.
- Use UUID primary keys for internal entities unless an existing repository convention requires otherwise.
- Store all timestamps as timezone-aware UTC instants; calculate expiry server-side.
- Use explicit status enums/check constraints and legal state transitions; do not rely on arbitrary client strings.
- Use append-only event/audit records for important state transitions; current-state rows may be updated transactionally.
- Store only opaque internal media references in client-facing rows. Telegram identifiers and credentials belong in a server-only mapping.
- Keep sensitive tables in a non-exposed schema where practical. Every exposed table needs RLS and least-privilege grants.
- Never store bearer tokens, signed media URLs or raw secrets in ordinary rows.
- Do not add any financial columns merely to reserve a place for future features.

## 2. Shared account and safety primitives

### Existing identity
- Supabase Auth user ID remains the canonical user identity.
- Existing profiles remain the public/profile identity source.
- Authorization uses verified Auth identity plus trusted database relationships; user-editable profile metadata is never an authorization claim.

### Proposed shared restriction records
A future implementation may need a common account/resource restriction primitive for blocks, suspensions and moderation actions. Before creating it, reconcile with any existing block/report tables or staged work. Do not duplicate existing social relationship data.

Logical fields:
- restriction ID
- subject user ID
- optional target user/resource
- restriction type and reason code
- effective start/end
- actor/service identity
- case reference
- created/updated timestamps

Only authorized server workflows may create or revoke restrictions. User-facing queries return only the minimum state needed to enforce interaction rules.

## 3. View Once domain — Supabase private Storage

The following entities belong to the ephemeral status system and must not be reused as creator-library membership records.

### 3.1 status_cubes
One owner's active status collection.

Logical fields:
- cube ID
- owner user ID
- lifecycle state
- created/updated timestamps

Rules:
- Unique active cube per owner, or derive the cube from active clips if a persistent cube row adds no value.
- The cube thumbnail is resolved from the owner's profile avatar; do not store a second independently editable cube image.
- A cube is available to a viewer while at least one clip is published, unexpired and not completed by that viewer.

### 3.2 status_clips
One short clip in a cube.

Logical fields:
- clip ID and cube ID
- owner user ID (denormalized only if required for efficient policy checks; maintain consistency)
- private Storage object key
- publication state: draft, uploading, processing, published, expired, deleted, rejected
- duration and validated media metadata
- selected representative frame/cover reference
- published_at, expires_at, created_at, updated_at
- moderation/restriction state if required

Constraints:
- Maximum six active clips per owner/cube.
- Maximum duration ten seconds, validated from actual media bytes server-side.
- expires_at is set from each clip's own publication time plus twelve hours; adding a clip never changes older expiry.
- Unique private object key; no public object path.
- Only server-controlled transitions can publish, expire or reject a clip.

Indexes:
- (cube_id, publication_state, expires_at)
- (owner_user_id, publication_state, expires_at)
- Partial index for published, unexpired clips if supported.

### 3.3 status_view_claims
One viewer's claim state for one clip.

Logical fields:
- claim ID
- clip ID
- viewer user ID
- state: claimed, completed, released/expired as explicitly approved
- claim generation/fencing counter
- hashed claim secret (never raw secret)
- lease expiry
- last accepted progress sequence and position
- claimed_at, last_progress_at, completed_at
- safe completion reason/version

Constraints:
- Unique (clip_id, viewer_user_id).
- At most one active claim generation per clip/viewer.
- Claim creation and generation increment must be atomic.
- A stale generation cannot update progress, complete or authorize media delivery.
- Do not consume a view on claim creation, metadata read, render, preload or buffering.
- A completed claim is terminal for that viewer/clip unless a separately approved recovery policy says otherwise.

Indexes:
- (viewer_user_id, state, lease_expires_at)
- (clip_id, viewer_user_id)
- Partial active-lease index.

### 3.4 status_view_events
Append-only state-transition and audit events.

Logical fields:
- event ID
- claim ID, clip ID and viewer ID
- event type and sequence
- claim generation
- server timestamp
- minimal safe metadata

No media bytes, bearer secrets or raw playback URLs. Events should support dispute/debugging without becoming detailed public watch history.

### 3.5 status_replies
Private owner-directed reply.

Logical fields:
- reply ID
- clip ID
- sender user ID
- recipient/owner user ID
- bounded text/payload
- created_at, edited_at, deleted_at
- moderation/report state as needed

Constraints:
- Recipient must equal clip owner.
- Only sender and recipient may read.
- Replies are not visible to other status viewers and do not create a group/chatroom.
- Apply length limits, rate limits and block/report checks.
- Notifications remain deferred; reply delivery must not depend on a notification feature.

## 4. Creator library domain — persistent private media

### 4.1 creator_libraries
One private library per creator account for the initial product model.

Logical fields:
- library ID
- owner user ID
- public discoverability state
- title/description
- lifecycle state: draft, active, paused, retired, restricted
- created_at, updated_at

Constraints:
- Unique owner user ID for the initial one-library-per-creator model.
- Public visitors may see only explicitly public identity/offer fields.
- Private catalogue metadata remains hidden until a valid entitlement exists.
- Pausing/retiring discovery does not silently rewrite existing access terms.

### 4.2 creator_library_videos
One creator-owned video item.

Logical fields:
- video ID and library ID
- owner user ID
- title/description and safe catalogue metadata
- publication state: draft, upload_pending, processing, ready_for_review, published, removed, rejected, failed
- current media version ID
- thumbnail/derivative internal IDs
- per-video download_allowed boolean, default false
- published_at, removed_at, created_at, updated_at

Constraints:
- Owner/library relationship must be consistent.
- A video cannot be published until validated media and origin verification succeed.
- Removal immediately blocks metadata, thumbnail, playback and download authorization before asynchronous deletion.
- Download permission is checked server-side on every request.
- Only published, non-restricted videos appear in entitled catalogues.

Indexes:
- (library_id, publication_state, published_at DESC)
- (owner_user_id, publication_state, updated_at DESC)

### 4.3 creator_media_assets
Provider-neutral internal media asset versions.

Logical fields:
- asset ID
- video ID
- version number
- processing state
- checksum, byte size, validated duration and codec/profile metadata
- private staging reference
- processing version
- created_at, ready_at, deleted_at

Constraints:
- Unique (video_id, version_number).
- Only one current published asset version per video.
- Staging reference is private and short-lived.
- Never store a public playback URL.

### 4.4 creator_media_origin_map — server-only
Maps internal asset IDs to the private origin.

Logical fields:
- origin mapping ID
- asset ID
- provider name
- opaque origin locator fields (Telegram channel/file references in the Telegram adapter's private domain)
- checksum and verified byte size
- upload/verification state
- created_at, last_verified_at, deleted_at

Security:
- Place in a non-exposed schema or separate server-only datastore.
- No direct client grants, no RLS policy that permits ordinary authenticated reads.
- Only the Telegram adapter and narrowly scoped operational services may read/write.
- Do not return provider identifiers or provider errors to clients.

## 5. Upload and processing domain

### 5.1 creator_upload_sessions
Logical fields:
- upload session ID
- library ID, video ID, creator user ID
- state: reserved, uploading, uploaded, validating, processing, ready, failed, cancelled, expired
- expected byte size and checksum as untrusted hints
- server-confirmed received byte count
- expiry timestamp
- fencing generation
- idempotency key
- created_at, updated_at, completed_at

Constraints:
- Unique creator/idempotency key within the defined operation scope.
- A session is bound to one creator and one video.
- The server enforces byte limits while receiving data.
- Expired/cancelled sessions cannot publish media.
- Repeated finalize calls are idempotent.

### 5.2 creator_upload_parts
Logical fields:
- part ID
- upload session ID
- part number or byte range
- server-confirmed size and checksum
- received timestamp

Constraints:
- Unique (upload_session_id, part_number).
- Overlapping or inconsistent ranges are rejected.
- Replayed part submissions cannot inflate received-byte accounting.

### 5.3 creator_media_jobs
Durable processing/origin/removal jobs.

Logical fields:
- job ID
- asset ID or upload session ID
- job type
- state: queued, leased, succeeded, retryable_failed, terminal_failed, cancelled
- idempotency key
- attempt count and next_attempt_at
- lease owner, lease expiry and fencing generation
- safe error code
- created_at, updated_at, completed_at

Constraints:
- Unique idempotency key per logical operation.
- Queue delivery is at-least-once; job handlers must be safe to retry.
- Lease generation fences stale workers.
- Terminal failures require an audited retry/recovery action.

### 5.4 creator_media_quota_usage
Logical accounting for creator upload/storage limits, only when limits are approved.

Fields:
- creator/library ID
- reserved bytes
- committed bytes
- item count
- period/window if quotas are periodic
- updated_at and reconciliation marker

Do not invent quota amounts in schema. Reservations and releases must be transactional/idempotent. Reconciliation jobs compare database accounting with staging/origin inventory.

## 6. Entitlement boundary — future business rule, no payment schema now

The creator library will eventually need an entitlement relation scoped to a specific member and creator. This is a future authorization dependency, not a reason to build payments now.

A future entitlement model should distinguish:
- member user ID
- creator/library ID
- entitlement state
- valid_from and valid_until
- source/approval reference
- state-change audit reference
- created_at and updated_at

Rules:
- Entitlement is per creator; following does not grant access.
- One creator's entitlement never unlocks another creator's library.
- The server evaluates current state and timestamps on every protected request.
- The client cannot create or edit entitlement state.
- Do not create payment attempts, provider event tables, financial ledgers, wallet balances, credit transactions or payout tables in this phase.
- Before real paid entitlements are activated, the owner must separately approve billing terms, payment provider, verification, refund/dispute and legal processes in the future business-systems phase.
- If a non-financial/manual pilot access grant is ever proposed, it requires an explicit product decision and audited authorization design; do not add hidden admin override fields now.

## 7. Playback and download enforcement

### 7.1 creator_playback_sessions
Logical fields:
- session ID
- viewer user ID
- creator/library/video/asset IDs
- state: active, closed, expired, revoked
- generation
- created_at, expires_at, last_revalidated_at, closed_at
- safe revocation reason code

Constraints:
- Session binds one viewer to one video/asset version.
- Session cannot be transferred to another viewer or item.
- Every byte Range/segment request rechecks current entitlement and publication/restriction state.
- Do not treat session creation as a permanent access grant.

### 7.2 creator_download_events
Append-only audit of download authorization decisions.

Logical fields:
- event ID
- viewer, creator, video and asset IDs
- allow/deny decision and reason code
- timestamp and safe request correlation ID

Do not store bearer tokens or download URLs. Download bytes remain protected by the gateway; an audit row is not an authorization grant.

## 8. Moderation, rights and audit boundaries

Potential entities, only after operational policy is approved:
- media_reports: reporter, resource, category, safe description, status, timestamps
- rights_cases: claimant, resource, jurisdiction/process state, evidence references, timestamps
- moderation_actions: case, actor, action, scope, reason, effective period
- private_evidence_refs: protected evidence locator, retention class and access policy
- security_audit_events: actor/service, resource, action, outcome, timestamp, correlation ID

Keep reporter identity hidden from creators by default. Evidence access must be case-scoped and audited. Do not create an unrestricted operator media browser.

## 9. Relationship and dependency overview

```mermaid
erDiagram
  AUTH_USERS ||--o| CREATOR_LIBRARIES : owns
  CREATOR_LIBRARIES ||--o{ CREATOR_LIBRARY_VIDEOS : contains
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_MEDIA_ASSETS : versions
  CREATOR_MEDIA_ASSETS ||--o| CREATOR_MEDIA_ORIGIN_MAP : stored_as
  CREATOR_LIBRARIES ||--o{ CREATOR_UPLOAD_SESSIONS : accepts
  CREATOR_UPLOAD_SESSIONS ||--o{ CREATOR_UPLOAD_PARTS : receives
  CREATOR_MEDIA_ASSETS ||--o{ CREATOR_MEDIA_JOBS : processed_by
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_PLAYBACK_SESSIONS : played
  CREATOR_LIBRARY_VIDEOS ||--o{ CREATOR_DOWNLOAD_EVENTS : downloads
  AUTH_USERS ||--o| STATUS_CUBES : owns
  STATUS_CUBES ||--o{ STATUS_CLIPS : contains
  STATUS_CLIPS ||--o{ STATUS_VIEW_CLAIMS : claimed
  STATUS_VIEW_CLAIMS ||--o{ STATUS_VIEW_EVENTS : records
  STATUS_CLIPS ||--o{ STATUS_REPLIES : receives
```

The diagram is conceptual. Existing Auth/profile tables are reused. Entitlement relations are omitted from the diagram because the final membership and financial model is deliberately deferred; the eventual creator-specific entitlement must be connected to the playback authorization path before paid access is enabled.

## 10. Key indexes and integrity requirements

At minimum, implementation design must consider:
- Unique active creator library per owner.
- Creator/library/video ownership consistency.
- Unique video version per video.
- Unique upload idempotency key and upload part number per session.
- Unique processing job idempotency key.
- Unique claim per (clip, viewer) and atomic active-claim generation.
- Unique current published asset version per video.
- Fast lookup of published/unexpired clips by cube and expiry.
- Fast lookup of a viewer's active/unconsumed status claims.
- Fast entitlement lookup by (creator/library, member) once entitlement is implemented.
- Playback session lookup by (viewer, session, generation).
- No broad index that exposes private rows through a public view.

Foreign keys should prevent orphaned records. Deletion policy must be explicit: metadata may be soft-deleted for audit, but media authorization must be revoked immediately; asynchronous byte deletion and audit retention are separate lifecycles.

## 11. Migration sequencing — future, gated

1. Reconcile proposed entities with existing live schema and all open draft PR migrations.
2. Finalize table ownership, exposed/private schema placement and RLS matrix.
3. Define check constraints, foreign keys, unique indexes and safe state-transition RPCs.
4. Add private Storage bucket/policies for View Once only after its delivery PoC passes.
5. Add creator-library metadata/upload/session tables only after architecture and hosting decisions are approved.
6. Add entitlement persistence only when the future membership/business phase is authorized.
7. Add financial/provider/ledger tables only in the final business-systems phase after explicit commercial approval.
8. Review migration rollback, backfill, data retention and staged rollout before any application.

No migration is created or applied by this document.

## 12. Explicit exclusions

- No checkout, payments, payment-provider events, financial ledger, creator earnings, payouts, wallet or credits.
- No Admin Panel, verification workflow or boost-token economy.
- No production SQL, RLS, bucket or Edge Function changes.
- No Telegram bot, media worker, gateway or queue deployment.
- No proof-of-concept or testing is performed.
- No PR merge, deployment or production data change is authorized.
- Ordinary feeds remain photo-only; no groups, shared rooms or chatrooms.

## 13. Next safe step

Review the proposed entities against the live schema and staged PR migrations in a read-only dependency reconciliation. Resolve naming and ownership conflicts before writing any SQL. Keep testing postponed and all live changes gated by explicit approval.
