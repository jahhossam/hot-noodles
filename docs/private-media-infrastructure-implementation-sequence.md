> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Private Media Infrastructure — Implementation Dependency Sequence
> **Migration sequence:** The migration-by-migration order, schema grants, RLS boundaries and separate existing-photo hardening workstream are specified in [Private Media — Migration-by-Migration Security and Release Sequence](private-media-migration-by-migration-sequence.md). Follow that sequence before preparing SQL. This implementation dependency document is updated to the approved Supabase private-Storage architecture; Telegram-origin steps are superseded.


**Status:** Documentation-only implementation plan  
**Scope:** View Once status media and the separate exclusive-member creator video library.  
**Current state:** Planning is documented. No private-media implementation, media PoC, migration, deployment, test run, paid infrastructure purchase, Telegram setup, or production change is authorized by this document.

## 1. Purpose and sequencing rule

This document turns the approved logical architecture, threat model, authorization matrix, data model, API contracts, hosting comparison, and PoC specification into a dependency-ordered implementation plan.

The two media products share identity and operational infrastructure, but they do not share entitlement semantics:

- **View Once** uses per-viewer, per-clip claim/completion state and independent clip expiry.
- **Creator library** uses creator-scoped membership entitlement and per-video playback/download permissions. Commercial activation remains deferred to the final business-systems phase.

The ordinary Home, Following, Discover, and Saved feeds remain photo-only. No groups, shared rooms, or chatrooms are introduced.

## 2. Non-negotiable authorization gates

Work must stop at each gate until its prerequisite is explicitly approved.

| Gate | Required evidence or approval | What it permits |
|---|---|---|
| G0 — Owner scope | Owner confirms the exact feature slice and separately authorizes the next activity | Only the named activity |
| G1 — PoC | Separate explicit authorization to run the isolated PoC; agreed test data and disposable environment | Isolated technical validation only |
| G2 — Architecture | PoC results, threat review, hosting/region/cost decision and operational ownership approved | Detailed implementation design |
| G3 — Schema/security | Physical schema, RLS, grants, RPCs, migration ordering and recovery plan reviewed as one system | A proposed migration set, not its application |
| G4 — Implementation | Explicit approval for the named code changes and target branch | Code changes in that scope |
| G5 — Environment | Explicit approval for the named non-production or production deployment/change | Only that environment/action |
| G6 — Release | Explicit release approval after testing has been reopened and required evidence reviewed | Controlled rollout |

“Proceed” in the planning conversation means continue documentation. It is not blanket authorization for G1–G6.

## 3. Dependency-ordered implementation sequence

### Stage 0 — Freeze the baseline and reconcile staged work

**Dependencies:** None.

1. Reconfirm the production React baseline and current migration history.
2. Re-fetch the live schema and staged PR inventory before designing physical migrations.
3. Resolve known migration version collisions and remove the redundant profile cascade migration.
4. Keep the deferred trust-badge migration out of the current release.
5. Review staged account deletion, media cleanup, upload reservation and private-profile policies together, including all write paths and Edge Function authentication.
6. Keep PR #4, PR #7 and the documentation PR separate until their combined effects are reviewed. No merge or migration application is implied.

**Exit evidence:** A version-unique, dependency-ordered candidate release set; combined RLS/policy review; explicit record of what is still staged versus live.

### Stage 1 — Isolated media proof of concept

**Dependencies:** Stage 0 inventory; PoC specification; separate G1 authorization.

Run only in disposable, non-production resources with synthetic media and test accounts.

1. Validate authenticated Supabase private-Storage reads and HTTP Range behavior for the View Once candidate path.
2. Verify that authorization is checked for every new request and Range request, and that revocation prevents subsequent reads.
3. Test browser playback, seeking, abort/reconnect, cache headers and in-memory playback handling on Android Chrome.
4. Validate Supabase private Storage upload, authenticated gateway retrieval and HTTP Range behavior for Creator Library media; never give clients bucket names, object keys, credentials or reusable storage URLs.
5. Test concurrent viewers, gateway interruption, origin failure, worker restart and bounded response behavior.
6. Measure startup latency, rebuffering, throughput, memory, storage, egress, gateway and worker costs.
7. Record residual limitations: media already delivered to a client cannot be recalled; browser capture cannot be guaranteed impossible.

**Exit evidence:** Reproducible results against the PoC acceptance matrix, measured cost model, security findings, unresolved risks and a recommendation for each transport. A failed gate means redesign, not bypass.

### Stage 2 — Hosting and operational foundation

**Dependencies:** Successful PoC; G2 approval.

1. Select the deployment topology and region based on measured Uganda pilot latency, provider availability, data handling, cost and recovery requirements.
2. Provision only explicitly approved environments and secrets.
3. Establish separate control-plane, media-gateway and media-worker deployment units.
4. Establish a durable queue with retry limits, dead-letter handling, idempotency, leases, fencing and operator-visible health.
5. Define backups, restore procedures, key rotation, alerting, capacity limits and incident ownership.
6. Keep Supabase Edge Functions focused on short control-plane operations; do not use them as long-running video proxies or transcoders.
7. Define network and credential boundaries so only approved server-side components can access private Storage objects and provider credentials.

**Exit evidence:** Approved architecture record, deployment/runbook, secret inventory, cost limits, recovery procedure and service health signals.

### Stage 3 — Shared identity and private-media control plane

**Dependencies:** Stage 2 topology; G3 schema/security approval.

1. Reuse Supabase Auth identity and existing profile identity.
2. Design separate logical and physical records for:
   - View Once clips, publication/expiry and per-viewer claims.
   - Creator library items, upload sessions and processing jobs.
   - Creator membership entitlement, only as a future authorization interface until the final financial phase.
   - Playback sessions, download grants/audits and moderation actions.
3. Keep opaque private Storage object references and provider credentials server-side, separate from user-owned `storage_connections`.
4. Define database constraints, RLS, service-role boundaries, SECURITY DEFINER functions, grants and audit events.
5. Define atomic claim, completion, expiry, revocation and idempotency behavior.
6. Ensure the creator entitlement interface denies access by default while no verified entitlement source is active. Do not create checkout or payment activation now.
7. Review policy composition with existing profile privacy, posts, media and Storage policies.

**Exit evidence:** Reviewed schema and authorization design, migration dependency graph, rollback/forward-repair plan, and API-to-database authorization traceability.

### Stage 4 — View Once media path

**Dependencies:** Stages 2 and 3; View Once-specific security review; dedicated private View Once bucket provisioned only in an approved environment.

1. Implement clip upload reservation and private staging with server-validated size, duration, container and codec.
2. Publish to the dedicated private View Once bucket only after validation; do not reuse the existing image-only photo bucket.
3. Implement the per-viewer claim state machine, lease/fencing and atomic completion.
4. Enforce independent 12-hour expiry per clip and six-clip/10-second product limits.
5. Authorize each media request; avoid public buckets and reusable signed URLs.
6. Implement viewer-bound delivery and client abort/revoke behavior proven by the PoC.
7. Add private owner-directed replies only after their privacy, blocking, retention and abuse rules are implemented.
8. Connect the cube rail and immersive viewer only after the API and state transitions are stable.

**Exit evidence:** View Once lifecycle and authorization paths implemented in the approved environment, with no creator membership or payment dependency.

### Stage 5 — Creator-library storage and delivery path

**Dependencies:** Stages 2 and 3; successful Supabase private-Storage/gateway PoC; separate creator-library security review.

1. Implement server-only Supabase Storage adapter with opaque object references; keep the adapter provider-neutral.
2. Implement resumable quarantine upload and media validation using dedicated workers.
3. Store validated source and derived playback outputs in the dedicated private Creator Library bucket; verify checksums and metadata before publication.
4. Implement the protected gateway with opaque asset handles, bounded streams and correct Range/206/416 behavior. The gateway fetches from Storage server-side.
5. Reauthorize every playback, thumbnail, Range and download request.
6. Enforce creator removal, item removal, account block/deletion and entitlement revocation for new requests.
7. Keep downloads disabled by default; require both creator permission and current viewer authorization.
8. Build the creator catalogue and dedicated player outside ordinary feeds. Do not publish video cards into Home/Following/Discover/Saved.

**Exit evidence:** Private Storage isolation, gateway authorization, upload-to-publication lifecycle and playback/download policy verified in an approved environment.

### Stage 6 — React product integration

**Dependencies:** Stages 4 and/or 5 API contracts and stable non-production endpoints.

Implement one surface at a time:

1. View Once cube rail, owner management and immersive viewer.
2. Viewer-specific progress, completion, expiry and already-consumed states.
3. Private owner-directed reply UI.
4. Creator profile private-library entry and entitled catalogue.
5. Creator upload/management workspace and processing states.
6. Dedicated member playback and optional authorized download UI.
7. Shared loading, empty, offline, retry, revoked, expired and failure states.

The existing React app remains the sole active frontend. Do not revive the old HTML implementation. Notifications remain deferred to finishing touches.

### Stage 7 — Security and operational hardening

**Dependencies:** Stages 4–6; testing explicitly reopened before any tests.

1. Review threat model against the actual implementation, including IDOR, JWT validation, RLS bypass, service-role leakage, origin enumeration, replay, claim races, cache leakage and log/analytics exposure.
2. Review upload abuse, decompression/container attacks, oversized files, queue poisoning and worker isolation.
3. Validate revocation, expiry, account deletion and creator removal across database, object storage, Telegram origin, gateway cache and in-flight responses.
4. Validate rate limits, concurrency caps, cost ceilings, queue backpressure, retries and dead-letter recovery.
5. Review privacy notices, reporting, rights handling, retention and support runbooks.
6. Test accessibility and reduced-motion behavior for the cube rail/viewer and all library surfaces.

**Exit evidence:** Approved security review, test report, operational runbooks, cost/abuse limits and resolved release-blocking findings.

### Stage 8 — Controlled rollout

**Dependencies:** G6 release approval.

1. Roll out schema and server capabilities before exposing client entry points.
2. Use feature flags and a small Uganda-only pilot cohort.
3. Keep View Once and creator library independently switchable.
4. Monitor authorization denials, playback startup, Range failures, queue lag, origin errors, egress, worker saturation and cost.
5. Define rollback and data-preservation behavior before each rollout step.
6. Expand only after agreed reliability, security and cost thresholds are met.

No public launch or scale-up is implied by completion of the plan.

## 4. Explicitly deferred work

The following remain outside this infrastructure sequence:

- Checkout, payment collection, provider webhooks and payment reconciliation.
- Creator earnings, fees, payouts, wallets, credits and boost-token economy.
- Admin Panel, official verification applications/review, badge issuance and appeals.
- Notification enhancements.
- Groups, shared rooms and chatrooms.
- Video posts or video cards in ordinary feeds.
- Final visual/theme polish.
- App-wide tests until the owner explicitly reopens testing.

Uganda-only initial launch and UGX as the intended initial currency are recorded product decisions. They do not authorize any financial implementation.

## 5. Critical-path summary

`Baseline reconciliation → separately authorized PoC → hosting decision → schema/RLS approval → control plane → media delivery paths → React integration → security validation → controlled rollout`

The View Once and creator-library delivery paths can proceed independently after the shared control plane, but both depend on proven transport, server-side authorization and operational controls. The creator-library membership interface must remain deny-by-default until a separately approved final business-systems phase supplies verified entitlement.

## 6. Current status

- Architecture, threat model, authorization matrix, logical data model and API contracts: documented.
- Hosting comparison and PoC specification: documented.
- This dependency sequence: proposed and documented.
- PoC: not run.
- Implementation: not started under this plan.
- Production migrations, buckets, Edge Functions, workers, gateway and paid infrastructure: unchanged.
- Tests: remain postponed.
- PRs: remain unmerged unless the owner separately authorizes a merge.

## 7. Next decision

The next owner decision is not a payment or provider decision. It is whether to authorize the isolated media PoC described in `private-media-proof-of-concept-specification.md`, after reviewing its test scope, disposable resources, data handling and cost ceiling. Until that explicit authorization is given, continue documentation and read-only planning only.
