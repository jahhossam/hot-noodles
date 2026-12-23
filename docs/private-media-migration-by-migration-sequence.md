# Private Media — Migration-by-Migration Security and Release Sequence

**Status:** Proposed implementation plan only. No migration files or SQL have been created or applied.  
**Date:** 2026-12-23  
**Architecture:** Supabase private Storage for both View Once and Creator Library; dedicated non-exposed `private_media` schema; provider-neutral storage adapter; separate entitlement domains.  
**Authoritative policy references:** [RLS and Authorization Policy Matrix](private-media-authorization-matrix.md), [Logical Data Model](private-media-logical-data-model.md), [Live Schema Reconciliation](private-media-live-schema-reconciliation.md), [Supabase Storage Architecture](private-media-supabase-storage-architecture.md).

> **Change-control boundary:** This sequence is documentation only. “Proceed” here does not authorize SQL, migration creation, database writes, bucket creation, policy changes, tests, a PoC, deployment, PR merge or production changes. Testing remains postponed until the owner explicitly reopens it.

## 1. Implementation principles

1. Keep all new private-media control-plane relations in the dedicated, non-exposed `private_media` schema. Do not place them in the existing `private` schema, because `authenticated` currently has USAGE there for existing application functionality.
2. Reuse Supabase Auth and `public.profiles.id` as the canonical identity. Do not create a second user identity.
3. Keep View Once claims/completion separate from Creator Library membership/entitlement.
4. Keep creator entitlement deny-by-default. No payment, checkout, membership sale, provider webhook, payout, wallet or credit implementation is included.
5. Keep private-media object keys, storage credentials, upload session tokens, job/outbox data, moderator evidence and internal audit rows out of client-readable schemas.
6. Treat grants, schema exposure, RLS, function EXECUTE, Storage policies and application gateway authorization as separate controls. Review them together.
7. Do not reuse the existing photo `private-media` bucket, `public.profile_media_objects`-style photo registry, existing photo signed-URL flow, `storage_connections` or current media Edge Functions without a separate compatibility/security review.
8. Never assume an Edge Function is suitable for video probing/transcoding or long-running byte proxying.
9. Every playback, thumbnail, download and Range request must be reauthorized by the application gateway.
10. A rollback must not restore access to removed/revoked media or delete user media data unexpectedly. Prefer forward repair for irreversible lifecycle events.

## 2. Pre-migration gates — no SQL

These are prerequisites, not migrations.

### P0 — Release baseline reconciliation

- Re-fetch live migration history and current schema immediately before implementation.
- Resolve timestamp collisions across staged PR #4 and PR #7 migrations.
- Remove/revise PR #4's redundant profile cascade FK migration after confirming the live FK.
- Keep PR #7 trust-badge migration deferred; verification applications, badge issuance/review and appeals belong to the future Admin Panel/business-systems phase.
- Review account deletion, media cleanup, upload reservations, private-profile policies and Edge Function auth as one dependency set.
- Keep PR #4, PR #7 and PR #6 independent until separately reviewed and explicitly approved.
- No migration may assume that a draft PR is already applied to production.

**Exit:** unique ordered release manifest with each item marked live, staged, excluded or newly proposed.


### P0.1 — Existing staged PR migration reconciliation

Before any SQL is prepared, follow [PR #4 / PR #7 — Migration Collision and Dependency Reconciliation](pr4-pr7-migration-reconciliation.md). It records the live validated profile-to-Auth cascade FK, excludes the redundant PR #4 FK migration, defers PR #7 trust badges, resolves duplicate migration versions, and orders the remaining migrations by dependency. It also records the overlapping React files that require one integration review. No staged migration is authorized for application by that reconciliation.

### P1 — Environment and cost approval

- The live Hot-noodles project is not a PoC environment.
- The other existing Supabase project is not assumed to be disposable or approved.
- Obtain explicit owner selection of a disposable isolated environment and a zero-cost ceiling.
- If creating/using an isolated environment incurs any cost, stop and present the quote; do not incur it.
- Do not create a Supabase branch because it may incur compute cost.
- The PoC remains unapproved and unrun.

**Exit:** explicit environment and cost approval, separate from approval to implement migrations.

### P2 — Server execution and role model

Before selecting grants, decide how the API/gateway/workers connect to Postgres:
- dedicated server-side DB roles with narrowly scoped grants, if supported by the chosen hosting topology; or
- a server-only Supabase service-role boundary with explicit application authorization and no client exposure, if narrower roles are not operationally feasible.

Do not assume a `service_role` credential is a least-privilege worker identity: it bypasses RLS. Do not share one broad credential with the browser, dispatcher, media worker and cleanup worker. Do not create custom roles or credentials until hosting and connection topology are approved.

**Exit:** role-to-component map, credential ownership/rotation plan and exact schema exposure decision.

### P3 — Final schema and migration review

- Resolve exact FK/delete semantics, uniqueness, indexes and state transitions.
- Confirm whether upload uses server-proxied bytes or narrowly scoped direct-to-quarantine uploads.
- Finalize media limits, retention, output profile and moderation gates.
- Review grants, RLS, functions, Storage policies and API authorization as one threat-model trace.
- Prepare forward-repair/rollback notes for each migration.

**Exit:** migration manifest and reviewed SQL proposal. This is still not permission to apply it.

## 3. Proposed migration sequence

The labels below are ordering labels, **not migration filenames or timestamps**. When implementation is separately approved, create each migration through the installed Supabase CLI's `supabase migration new <descriptive_name>` command; do not invent timestamp prefixes. Re-check the CLI version/help at that time. Do not apply these proposed migrations now.

### M01 — Private-media schema boundary and default privileges

**Purpose:** establish the new isolated namespace before any private-media relation exists.

Proposed scope:
- Create the dedicated `private_media` schema with a controlled owner.
- Ensure it is not included in the project's exposed Data API schemas.
- Revoke schema USAGE and object privileges from `PUBLIC`, `anon` and `authenticated`.
- Set schema-scoped default privileges for the actual object-creating role so future tables, sequences and functions do not silently acquire client privileges.
- Revoke default function EXECUTE from `PUBLIC` for functions created by that role in this schema; explicitly grant EXECUTE only when a reviewed function is required.
- Grant schema USAGE and object privileges only to the approved server-side role(s) selected in P2.
- Do not alter the existing `private` schema or its current boost policies/grants.
- Do not modify default privileges globally for `public` or revoke grants from existing photo/social tables.

**Dependencies:** P0–P2.  
**Security review:** schema exposure, owner, role inheritance, default ACLs, PUBLIC EXECUTE, Supabase Data API schema allowlist.  
**Recovery:** if the schema is unused, revoke any newly granted role access and remove it only after confirming no dependent objects; do not touch existing schemas.  
**Exit:** new namespace is not reachable by client roles; approved server roles can reach only intended objects.

### M02 — Creator Library catalogue and immutable asset identity

**Purpose:** create the minimal relational identity for creator libraries, videos and immutable media versions.

Proposed scope:
- `creator_libraries`
- `creator_library_videos`
- `creator_media_assets`
- required creator/profile foreign keys and unique constraints
- lifecycle/version constraints and owner-scoped indexes
- RLS enabled on every table immediately at creation
- no client-role table grants
- no public catalogue view and no Storage objects yet

**Dependencies:** M01; confirmed Auth/profile FK behavior.  
**Security review:** creator ownership, cross-creator IDOR, immutable asset version, soft removal/restriction, FK cascade behavior and safe public metadata boundary.  
**Recovery:** additive schema rollback only before rows/media exist; after data exists, use forward repair and explicit retention rules.  
**Exit:** catalogue identity can exist without granting access to any media bytes or exposing protected catalogue metadata.

### M03 — Upload sessions, quarantine objects and storage references

**Purpose:** model upload ownership and private object references without exposing provider details.

Proposed scope:
- `creator_upload_sessions`
- `creator_upload_parts` only if the approved upload protocol requires multipart/resumable part rows
- `private_media_objects`
- quarantine/final object purpose, immutable opaque object identity, expected/actual size, checksum, content-type claim, lifecycle and retention metadata
- unique idempotency constraints and upload-session expiry indexes

Do not store provider credentials in these rows. Do not use user-owned `storage_connections` as the server's private object registry.

**Dependencies:** M02; upload protocol and limits approved; isolated storage path proven.  
**Security review:** session-to-owner binding, opaque object key generation, path traversal, overwrite prevention, size/checksum validation, replay, abandoned uploads and object enumeration.  
**Recovery:** expire/cancel sessions and queue cleanup; never delete a referenced published object as a rollback shortcut.  
**Exit:** upload reservations can be tracked safely, but no asset can be published or played.

### M04 — Durable processing jobs, attempts and transactional outbox

**Purpose:** make processing dispatch reliable and idempotent.

Proposed scope:
- `private_media_jobs`
- `private_media_job_attempts`
- `private_media_outbox`
- job idempotency key and input asset-version binding
- lease owner, lease expiry, heartbeat, monotonically increasing fencing generation
- retry schedule, bounded attempts, terminal/dead-letter state and safe error codes
- transactional outbox event inserted in the same transaction as the state change that requires work
- indexes for claimable jobs, expired leases, undispatched outbox events and asset-version lookups

No queue product, worker host or paid resource is selected by this migration. The database outbox is not itself a deployed queue/worker.

**Dependencies:** M02–M03; job catalogue and server role model approved.  
**Security review:** only the current lease/fencing generation can commit; duplicate delivery is harmless; dispatcher cannot read media bytes; workers cannot approve moderation or mint entitlements.  
**Recovery:** requeue only from recorded state; stale workers must fail closed; preserve attempt history.  
**Exit:** job state can be persisted transactionally; no real worker is deployed.

### M05 — Validation, moderation and publication controls

**Purpose:** prevent unverified or unreviewed Creator Library media from becoming visible.

Proposed scope:
- technical validation/probe/scan/output verification metadata, with versioned results
- `creator_media_outputs`
- `creator_media_reviews`
- `creator_media_restrictions`
- immutable moderation decision/audit linkage and safe creator-facing outcome fields
- publication constraints requiring current asset version, required verified outputs, required thumbnail and approved moderation decision
- removal/restriction transaction inserts cleanup/revocation outbox events

Technical pipeline is: quarantine → integrity check → media probe → malware/content scan where supported → transcode → output verification → thumbnail generation → human moderation → publish. Inconclusive scanner/probe states fail closed. No AI/human inspection capability is claimed until a real tool and process are selected.

**Dependencies:** M03–M04; media profile and review policy approved.  
**Security review:** creators cannot approve own assets; reviewers cannot change technical validation; one-way/controlled decisions; no confidential evidence leak; late worker cannot republish removed media.  
**Recovery:** moderation/review changes use audited forward transitions; never roll back to published if the asset is restricted or removed.  
**Exit:** publication is a guarded state transition; no public/private playback endpoint is exposed yet.

### M06 — Creator entitlement, playback sessions and download grants

**Purpose:** provide separate creator-scoped authorization records without implementing commerce.

Proposed scope:
- `creator_memberships` or the approved entitlement relation
- `creator_playback_sessions`
- `creator_download_grants`
- `private_media_access_events`
- current membership status and expiry, creator scope, source/reference metadata that does not imply payment integration
- playback session actor/creator/video/asset-version binding, idle and absolute expiry, revocation
- separate download grant actor/creator/video binding and short expiry
- access audit with no tokens, object keys, media bytes or unnecessary personal data

**Critical deny-by-default rule:** no client, creator or worker can activate an entitlement. Until the future business-systems phase defines and authorizes a verified entitlement source, every unprovisioned member is denied. No checkout, provider webhook, pricing, billing, refunds or payouts are added.

**Dependencies:** M02, M05; gateway session contract; membership privacy policy approved.  
**Security review:** cross-creator access, expired/suspended/revoked membership, stale JWT/session behavior, grant revocation, every Range request, audit privacy.  
**Recovery:** revoke sessions/grants before or in the same transaction as entitlement suspension, removal or restriction.  
**Exit:** server can deny/allow only explicitly provisioned synthetic or approved entitlement records; no commercial activation path exists.

### M07 — View Once clips, claims, events and private replies

**Purpose:** implement the independent ephemeral status data model.

Proposed scope:
- `status_cubes`
- `status_clips`
- `status_view_claims`
- `status_view_events`
- `status_replies`
- per-clip publication and 12-hour expiry timestamps
- six-active-clip owner cap, 10-second duration constraint
- claim generation, lease/fencing, completion and idempotency constraints
- private reply sender/recipient relationship and retention fields

**Dependencies:** M01, M03–M04 and shared server-side storage adapter; View Once state machine finalized.  
**Security review:** one claim per viewer/clip generation, concurrent claim races, only accepted completion consumes, owner cannot inspect another viewer's private claim/reply, no downloads, independent expiry.  
**Recovery:** completion and expiry are terminal for the claim; new clips never reset old expiry; media removal immediately revokes new reads.  
**Exit:** View Once metadata/claim state can be represented separately from Creator Library; no UI or gateway is implied.

### M08 — Storage buckets and Storage object policies (provisioning + migration)

**Purpose:** establish two separate private video buckets and their minimum Storage policy boundary.

This is a coordinated provisioning step, not assumed to be entirely a SQL migration:
- provision one private bucket for View Once and one for Creator Library only after isolated environment and cost approval;
- use approved MIME/size limits after the actual media profile is selected;
- keep both non-public and distinct from existing photo `private-media` and public `profile-avatars`;
- add narrowly scoped Storage object policies only if the selected server-side access path requires them;
- deny `anon` and ordinary `authenticated` direct listing/read/write/delete;
- if direct-to-quarantine upload is selected, permit only one short-lived session-bound path and operation; no arbitrary key choice or overwrite;
- ensure the gateway/worker server identity can access only the required bucket paths;
- no signed URL is returned to a client for playback.

Do not use an SQL insert into `storage.buckets` as a substitute for the approved provisioning workflow without checking the current Storage API/management procedure.

**Dependencies:** M01–M07; approved isolated project, media limits, gateway/worker access model.  
**Security review:** Storage schema grants/policies, bucket public flag, list access, object path ownership, cross-bucket access, service credential exposure, upload overwrite.  
**Recovery:** disable access policies before deleting test buckets; retain or explicitly purge objects under the approved cleanup/retention plan.  
**Exit:** buckets are private and accessible only through the approved server-side path.

### M09 — Narrow database functions and transactional state operations

**Purpose:** add only those SQL functions that materially need atomic database behavior.

Potential operations:
- claim next job with lease/fencing
- heartbeat/complete/fail a job with current fencing generation
- finalize a View Once claim/completion
- atomically reserve/publish an asset after rechecking state/version
- append server-authorized audit event

Prefer ordinary application transactions or `SECURITY INVOKER` functions. If a `SECURITY DEFINER` function is unavoidable:
- place it in non-exposed `private_media`;
- set a safe fixed `search_path` (prefer empty and schema-qualify references);
- validate caller identity and all resource relationships inside the function;
- use a minimally privileged owner;
- revoke default PUBLIC EXECUTE and grant EXECUTE only to the exact server role;
- do not rely on a client-provided actor ID;
- inspect every nested function/table permission and run Supabase Security Advisors when testing/implementation is authorized.

**Dependencies:** M01–M08; exact operations and server roles approved.  
**Security review:** PUBLIC EXECUTE, schema exposure, search path, caller spoofing, bypass-RLS behavior, transaction boundaries and idempotency.  
**Recovery:** replace function with a forward-safe version; do not remove a function while active API versions still call it.  
**Exit:** each function has an explicit caller/privilege contract and a corresponding authorization scenario.

### M10 — Gateway/API integration and safe projections

**Purpose:** expose only application-level operations needed by React and workers.

This is principally application code, not a database migration. Database changes, if any, are limited to safe read projections or narrowly required indexes.

- public creator overview returns only explicitly approved public fields;
- protected catalogue requires owner or current entitlement for that exact creator;
- playback/thumbnail/download endpoints reauthorize every request including GET, HEAD and Range;
- View Once media endpoint checks exact clip, viewer claim generation, completion, expiry and removal state;
- creator processing status exposes safe stage/reason fields only;
- no raw storage key, provider URL, service key, job internals, moderator notes or another user's claims/replies;
- no public video preview or video feed card;
- no direct browser access to `private_media` relations.

**Dependencies:** M01–M09; gateway and worker infrastructure separately approved and proven.  
**Security review:** BOLA/IDOR, cache headers, Range semantics, cross-creator leakage, JWT/session revocation, rate/size limits and log redaction.  
**Recovery:** feature flag off; preserve database state and deny new media requests.  
**Exit:** application endpoints have documented authorization traces; no rollout implied.

## 4. Separate workstream — existing photo/social database hardening

This workstream must not be bundled into M01–M10. It changes existing live application behavior and needs its own review, branch/PR and separately authorized migration set.

### H01 — Existing grants and default ACL inventory

- Re-read actual grants on every existing `public` relation, sequence, view and function.
- Inspect default ACLs for the actual object-creating roles, including `postgres` and any migration role.
- Identify which client grants are actually needed by the React app, RPCs, triggers and generated Data API calls.
- Specifically inventory `TRUNCATE`, `TRIGGER`, `REFERENCES` and Postgres 17 `MAINTAIN`, which RLS does not constrain.
- Inventory function EXECUTE inherited through PUBLIC, security-definer functions, schema USAGE and exposed schemas.
- Keep the existing `private` schema grant and boost policy intact unless a separate dependency-reviewed change is approved.

**No changes in H01.** Produce a relation-by-relation grant diff and owner approval.

### H02 — Remove only proven-unneeded existing grants

- Prepare explicit per-table/per-function/per-sequence changes, not a broad blanket revoke.
- Preserve current photo feed, profiles, follows, posts, likes, comments, bookmarks, boosts and notifications behavior.
- Keep server-side access only where a documented caller requires it.
- Do not remove privileges used by triggers, functions or migrations without updating and reviewing those dependencies.
- Do not modify public views without checking `security_invoker=true` and underlying privileges.

**Exit:** reviewed privilege diff, app dependency map and rollback plan.

### H03 — Default privileges and function EXECUTE hardening

- Decide whether to revoke automatic client table/sequence grants for future `public` objects.
- Account for the Supabase platform default change enforced for existing projects on 2026-10-30: new public tables no longer receive automatic Data API grants, while existing grants remain.
- If changing defaults, scope to the actual object-creating role/schema and review PUBLIC function EXECUTE separately.
- Explicitly grant any future public Data API surface; do not assume table creation makes it reachable.
- Review RLS and grants as a unit for every exposed relation.

**Exit:** migration-creator-specific default ACL plan and verified expected behavior for newly created public objects.

### H04 — Existing security-definer and view review

- Review each security-definer function's owner, fixed search path, caller check, argument validation, nested object privileges, EXECUTE grants and RLS bypass.
- Prefer security invoker unless a narrowly justified definer operation is essential.
- Keep definer functions outside exposed schemas and revoke PUBLIC EXECUTE.
- Preserve `security_invoker=true` on `public.post_feed` and `public.profile_boost_totals`.
- Review any new view for owner-context bypass and underlying table grants.

**Exit:** function/view inventory and explicit allowlist.

### H05 — Existing Storage policy review

- Review existing photo bucket policies independently from the new private video buckets.
- Do not loosen `private-media` to support video.
- Do not alter public avatar behavior unless a separate product/security requirement exists.
- Confirm all current photo media Edge Function auth and object ownership before any reuse.

**Exit:** photo-path regression review and separate Storage policy diff.

## 5. Dependency graph

```text
P0 live/staged reconciliation
  └─ P1 isolated environment + cost approval
      └─ P2 API/worker role and connection model
          └─ P3 reviewed physical schema
              └─ M01 private_media schema and defaults
                  └─ M02 creator catalogue + asset identity
                      ├─ M03 upload sessions + objects
                      │   └─ M04 jobs + attempts + outbox
                      │       └─ M05 validation + moderation + publication
                      │           └─ M06 entitlement + playback/download grants
                      └─ M07 View Once domain (separate authorization)
                  └─ M08 private Storage buckets/policies (after env approval)
                      └─ M09 narrow atomic DB functions
                          └─ M10 API/gateway + React integration

H01 existing grants inventory
  └─ H02 existing grant changes
      ├─ H03 default ACL changes
      ├─ H04 function/view hardening
      └─ H05 existing photo Storage policy review
```

M07 can be developed after the shared schema/upload/job primitives without waiting for Creator Library membership activation. M06 must remain deny-by-default. M08 provisioning is environment-dependent and must not be performed in the live app project as a shortcut.

## 6. Migration authoring, review and execution gates

When implementation is separately authorized:

1. Re-read current Supabase changelog and relevant docs.
2. Re-fetch live migrations and schema; do not rely on this document as a permanent snapshot.
3. Use the installed CLI's `supabase migration new <descriptive_name>` after checking `supabase --version` and `supabase migration --help`.
4. Review the generated migration filename/version and order it against the live migration history and PR #4/#7 dependency resolution.
5. Keep each migration narrow and additive where possible; include explicit schema grants, default ACLs, RLS and function EXECUTE decisions in the same reviewed unit.
6. Inspect the SQL diff and run a schema/policy review in the isolated environment only after separate approval.
7. Run Supabase Security Advisors and the authorized RLS/Storage authorization suite only after testing is explicitly reopened.
8. Generate/verify migration history according to the then-current Supabase workflow.
9. Obtain explicit approval before applying to any hosted project.
10. Obtain a separate deployment/release approval before exposing endpoints or React entry points.

No migration should be applied to the live Hot-noodles project as part of documentation planning.

## 7. Current blockers and stop conditions

Stop if:
- the only available environment is the live app project;
- isolated project creation or use is not confirmed zero-cost and approved;
- the role/connection model is unresolved;
- PR #4/#7 migration collisions remain unresolved for a combined release;
- any new table is accidentally exposed to Data API roles;
- `authenticated` or `anon` receives schema USAGE on `private_media`;
- a public/ordinary client can list/read private video objects;
- a worker can publish without current fencing generation or required review;
- entitlement can be minted by client or creator;
- a View Once claim can be consumed by preload/buffer/partial playback;
- a Range request bypasses fresh authorization;
- a rollback can restore access to removed/revoked media;
- a step requires paid infrastructure before a cost ceiling is approved.

## 8. Supabase platform guidance applied

Supabase's current Data API security guidance treats grants and RLS as separate layers. It documents that on existing projects default privileges may grant broad table privileges including `TRUNCATE`, `REFERENCES`, `TRIGGER` and, on PostgreSQL 17, `MAINTAIN`; disabling automatic Data API exposure does not automatically remove every non-Data-API privilege. Existing objects retain their grants. Function EXECUTE through PUBLIC must be reviewed separately. New public tables need explicit grants to be reachable through the Data API after the 2026-10-30 rollout. These facts reinforce the separate H01–H04 workstream and the explicit private schema boundary.

Official references:
- [Supabase — Securing your API](https://supabase.com/docs/guides/api/securing-your-api)
- [Supabase — Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)
- [Supabase — Database views](https://supabase.com/docs/guides/database/views)
- [Supabase — Breaking change: tables not exposed to Data and GraphQL API automatically](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)

## 9. Current status

- This sequence is a proposal, not executable SQL.
- No migration files created.
- No SQL run or schema changed.
- No grants, RLS, Storage policies or buckets changed.
- No worker, queue, gateway or Edge Function deployed.
- No PoC or tests run.
- No PR merged and no production deployment.
- Payment, checkout, membership sales, earnings, payouts, wallets and boost-credit economy remain deferred.
