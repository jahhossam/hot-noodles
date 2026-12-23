> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Phase 7 — Creator Library Architecture and Dependency Audit

**Status:** Architecture/dependency audit; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Last checked against live Supabase:** 2026-12-23  
**Related specifications:** `creator-library-end-to-end-member-experience.md`, `creator-library-upload-and-publishing-pipeline.md`, `creator-library-playback-and-download-experience.md`, `creator-library-telegram-gateway.md`, `creator-membership-entitlement-lifecycle.md`, `creator-library-audience-access-rules.md`, `creator-library-moderation-and-rights-workflow.md`, `creator-monetization-earnings-and-payouts.md`, `creator-workspace-and-operations-dashboard.md`.

This audit turns the Phase 7 product specifications into an implementation dependency map. It distinguishes the live production baseline from draft work and target components. It does not implement code, create migrations, deploy services, configure Telegram, run a media proof-of-concept or change production.

## 1. Executive finding

Phase 7 is **specified at product and conceptual architecture level, but not implementation-ready for paid public launch**. The live Supabase project currently provides Hot-noodles identity, social data, photo media registration, boost accounting and three photo-media Edge Functions. It does not currently contain creator-library, membership, payment, upload-job, Telegram-origin or protected-video-gateway components.

The agreed target split remains:
- Supabase: identity, application metadata, creator membership/entitlement authority, payment event records and operational state.
- Private Telegram channel: creator-library origin/archive, accessed only by a server-side Telegram adapter.
- Dedicated application API/control plane and protected media gateway: authorization, upload sessions, playback/download sessions and byte delivery.
- Dedicated media worker: probing, validation, scanning, thumbnail generation and transcoding.
- Separate provider decision for View Once: Supabase private Storage, not the creator-library Telegram origin.

The creator library must remain separate from View Once and from the ordinary photo-only feeds.

## 2. Evidence-based current baseline

### 2.1 Live Supabase inventory

Read-only inspection of the connected project on 2026-12-23 found 15 applied application migrations, these public application tables:
- `profiles`, `rooms`, `posts`, `media_objects`, `storage_connections`
- `follows`, `likes`, `comments`, `bookmarks`, `post_unlocks`
- `boost_contributions`, `notifications`
- Private schema: `account_boost_totals`

The inspected application tables have RLS enabled. The current schema has no creator-library video catalogue, membership/entitlement, membership payment-event, upload-session/job, playback-session, download-audit, creator payout-ledger or Telegram-origin mapping tables.

The three active Edge Functions are:
- `media-upload-url`
- `media-finalize`
- `media-url`

These are the existing photo-media functions. Their existence does not make them suitable for long-video uploads, transcoding or protected Telegram streaming. In particular, `media-finalize` is currently deployed with JWT verification disabled; its existing authentication and request-validation behavior must be reviewed before reuse or extension. This audit does not inspect or change those function implementations.

The live migration inventory ends with the existing profile/avatar and social/feed foundation. No Phase 7 database migration is present in the live migration history. The live table inventory does not establish whether any unused Storage bucket exists; a dedicated library bucket/origin must not be assumed.

### 2.2 Draft work is not live

- PR #4 contains staged community-data performance, media reliability/cleanup and account-deletion work. It is still draft/unmerged and its migrations/functions are not production capabilities.
- PR #6 contains Phase 6/7 planning documentation. It is draft/unmerged.
- PR #7 contains staged profile/settings work and multiple unapplied migrations. It is draft/unmerged.

Do not treat code, SQL, UI or security rules in those branches as deployed. Resolve the repository's draft PR rollout and dependency ordering separately before relying on any of that work. No PR merge or live migration is authorized by this audit.

## 3. Target architecture — service boundaries

| Component | Responsibility | Runtime placement | Must not do |
|---|---|---|---|
| React client | Creator Studio, offer pages, member catalogue, player, membership centre | Existing React app | Hold Telegram secrets; decide entitlements; expose origin references |
| Supabase Auth | User identity and session validation | Existing Supabase project | Treat user-editable profile metadata as authorization |
| Supabase application DB | Creator/library records, plans, memberships, entitlement periods, payment events, job/session state and audit records | Existing Supabase Postgres | Store video bytes or become a long-lived video proxy |
| Control-plane API | Authenticated commands, upload/playback/download session creation, provider callbacks and policy checks | Dedicated backend service; exact host TBD | Stream large media through short-lived function execution |
| Protected media gateway | Authorize each request/range/segment and deliver video bytes without exposing Telegram | Persistent service close to origin/delivery layer | Trust a stale client membership flag or reveal Telegram identifiers |
| Media worker | Probe, validate, scan, thumbnail, transcode, transfer and reconcile media | Persistent worker/managed media processing | Run inside a short-lived Supabase Edge Function |
| Job queue | Durable processing, retry, lease/fencing, dead-letter and recovery | Managed queue or durable DB-backed queue; vendor TBD | Use an in-memory queue as the sole source of truth |
| Telegram origin adapter | Upload/retrieve private media and reconcile Telegram references | Server-only worker/gateway module | Be callable by browser clients |
| Telegram private channel | Origin/archive for creator library | Telegram private infrastructure | Provide authorization or direct public playback URLs |
| Payment provider adapter | Checkout, signed webhook verification, refunds and reconciliation | Control-plane backend | Activate membership from client redirects/screenshots |
| Operations/audit | Trace state transitions, failures, security actions and financial reconciliation | Database plus protected logs/monitoring | Log bearer tokens, video URLs, Telegram secrets or raw media |

**Hosting decision remains open.** A single VPS may eventually host the control plane, gateway and workers for an initial pilot, but only after sizing, availability, storage, bandwidth, backups and operational ownership are evaluated. Do not assume Supabase Edge Functions are a replacement for persistent streaming or media workers.

## 4. Logical data model — proposed domains, not physical schema

Use separate domains and ownership boundaries. Final table names, column definitions, indexes and RLS policies are to be designed during implementation planning.

### A. Creator/library catalogue
- Creator library: owner, public discoverability, description, status and configuration.
- Membership offer and immutable offer versions: public terms, plan price/currency/billing interval once approved, benefits and effective dates.
- Library video: creator, public-safe metadata, publication/removal state, thumbnail reference and per-video download permission.
- Private origin mapping: internal media ID, provider, Telegram channel/file references, checksum, processing version and retention state. Place in a non-exposed schema or equivalent server-only store; never return origin identifiers to clients.

### B. Upload and processing
- Upload session: creator, item, expected constraints, received parts, expiry, generation/fencing token and status.
- Upload part receipts: authoritative part number/offset, size and checksum.
- Processing job: media ID, job type, queue state, attempt count, lease, idempotency key and safe failure code.
- Media derivatives: approved playback rendition, poster/thumbnail and caption tracks, each tied to a processing version.
- Quota reservation/usage: enforce creator limits without double counting retries or failed uploads.

### C. Membership and payments
- Membership plan/version.
- Membership relationship scoped to one creator and one member.
- Entitlement periods with start/end and source event.
- Append-only provider payment events, renewal, refund and dispute events.
- Payment attempts and reconciliation state.
- Do not introduce complimentary/admin grants until the future Admin Panel permission model is designed. No wallet/boost-credit integration belongs in this phase.

### D. Playback, download and enforcement
- Playback session: viewer, creator, video, generation, expiry/revalidation policy and revocation state.
- Download authorization/audit event: viewer, video, permission decision and timestamp; never log the download bearer secret.
- Moderation/rights case and restriction state, with separately protected evidence references.
- Security/audit events for membership, publication, removal, entitlement and administrative transitions.

### E. Financial ledger (later dependency)
- Immutable creator earning allocations, fee components, reversals and payout records only after provider, commercial terms, legal/KYC and payout rails are approved.
- Store monetary amounts as integer minor units with explicit ISO currency. Never sum currencies without a recorded FX conversion.
- Creator earnings are not a spendable wallet. Wallet/boost-token economy and admin controls remain deferred to the future Admin Panel/business-systems phase.

## 5. API/control-plane contract map

These are logical operations, not deployed endpoints. Prefer authenticated, versioned API routes with explicit request/response schemas and idempotency keys.

| API family | Required operations | Authorization boundary |
|---|---|---|
| Creator library | Read public offer; read own Studio; update library settings | Public-safe offer read; owner-only Studio writes |
| Offers | Create draft/version, preview, publish, pause/retire | Creator owns offer; published terms immutable by version |
| Membership | Create checkout attempt, read own memberships, cancel renewal | Member acts only on own membership |
| Provider webhook | Verify signature, persist event, reconcile payment/refund/dispute | Provider signature and idempotency; no browser trust |
| Catalogue | List published metadata and authorized thumbnails | Current entitlement for exact creator, except public offer/identity |
| Upload | Reserve session, upload/confirm parts, resume, finalize, cancel, query status | Authenticated creator owns library/session; quotas enforced server-side |
| Publication | Review, publish, replace, remove | Creator ownership plus validation/moderation gates |
| Playback | Create session, renew/revalidate, authorize byte range/segment, close session | Current entitlement + published item + account eligibility on each request |
| Download | Request one-video download authorization and deliver bytes | Current entitlement AND creator-enabled per-video permission |
| Moderation/rights | Submit report/claim, read own case status, respond/appeal | Reporter privacy; restricted case access; no public case metadata |
| Creator earnings | Read aggregate ledger and transaction history | Creator sees only their own reconciled records; enable after commercial model approval |

Never expose service-role keys, Telegram credentials, origin IDs, private object paths, provider secrets or reusable media URLs in React bundles or API responses. Never put bearer credentials in query strings.

## 6. Background workers and durable jobs

Required worker classes:
1. **Media intake/validation:** verify received bytes, checksums, container, codec, duration, dimensions, bitrate and policy constraints.
2. **Media processing:** create approved mobile rendition(s), poster/thumbnail and optional captions; re-probe output.
3. **Telegram origin transfer:** upload once idempotently, verify receipt and store server-only origin mapping.
4. **Removal/retention:** block new access immediately, then delete Telegram origin and derivatives, retrying safely and recording completion evidence.
5. **Payment reconciliation:** reconcile delayed/missing provider events and payment attempts without double-activating periods.
6. **Entitlement lifecycle:** expire periods and update derived state; authorization must still compute from authoritative timestamps/state and fail closed if a scheduler is delayed.
7. **Quota reconciliation:** release failed/expired reservations and reconcile staged/origin storage usage.
8. **Moderation/rights workflow:** notify authorized operators, apply restrictions and preserve required evidence under approved retention policy.

Every job needs a stable idempotency key, bounded retries, a lease/fencing generation, structured safe error code, retry/backoff policy, dead-letter/manual recovery path and an audit trail. The database state is authoritative; queue delivery is at-least-once and must be safe to repeat.

## 7. Security and privacy policy gates

### Identity and authorization
- Validate the Supabase user JWT server-side for every user-scoped request.
- Derive user ID from verified claims, never from a client-supplied owner/member ID.
- Use ownership predicates in RLS; `TO authenticated` alone is not authorization.
- Do not use user-editable `user_metadata` for role, creator, membership or access decisions.
- Keep sensitive tables in non-exposed schemas where practical; enable RLS on exposed tables and grant only required operations.
- Use narrowly scoped server-only database access. If a SECURITY DEFINER function is genuinely required, isolate it in a non-exposed schema, validate caller identity and arguments, revoke default PUBLIC execute and audit its bypass behavior.

### Media confidentiality
- No public buckets or reusable signed URLs for creator videos.
- Every playback Range request or segment and every download request must be independently authorized against current entitlement, video publication/removal state, account restrictions and creator download policy.
- Use short-lived internal grants bound to viewer, item, session and generation; no origin details reach the browser.
- Revoke new access immediately on expiry, refund/dispute action under approved policy, suspension, creator removal or account restriction. Define bounded treatment of already-open responses in the PoC.
- Apply private/no-store cache behavior; prevent CDN, browser, service-worker, shared-device and referrer leakage. Do not cache protected media across users.
- Never log video bytes, signed URLs, bearer tokens, Telegram credentials/file IDs/channel IDs or raw payment secrets.

### Abuse, privacy and rights
- Rate-limit upload, playback-session creation, Range concurrency, downloads and provider webhook processing.
- Private viewing activity and member lists are not public profile data.
- Reporters are not exposed to creators by default.
- Creator removal blocks new reads first; asynchronous origin deletion must not leave a still-authorized route.
- Define retention and evidence access before moderation tooling is built.
- Disclose that authorized downloads can be copied and browser DRM/capture prevention is not absolute.

## 8. Dependency graph and recommended implementation order

```mermaid
flowchart TD
  A[Owner decisions: market, currency, provider, billing terms] --> B[Threat model and hosting/cost design]
  B --> C[Domain schema and RLS design]
  B --> D[Media PoC: Telegram retrieval, Range, Android playback]
  C --> E[Control-plane API and provider adapters]
  D --> F[Gateway and media worker implementation]
  E --> G[Membership/payment/entitlement lifecycle]
  F --> H[Upload, processing and Telegram origin pipeline]
  G --> I[Protected catalogue and playback authorization]
  H --> I
  I --> J[Creator Studio and member library UI]
  G --> K[Financial ledger and payout integration]
  K --> L[Creator earnings UI]
  J --> M[Moderation, operations and release readiness]
  L --> M
```

Recommended gated sequence:

1. **Decision closure:** approve target market(s), currency, membership model (fixed pass vs recurring), provider, plan/price/fees, cancellation/refund/dispute policy, download policy, media size/duration limits and hosting budget. No payment activation before this.
2. **Architecture validation:** threat model, privacy/rights review, hosting topology, operational owner, cost model and recovery objectives.
3. **Isolated media PoC:** compare Telegram Bot API modes/origin retrieval, test representative file sizes, upload/retrieval, Range/seek, Android Chrome, concurrency, revocation and gateway throughput. No production integration until results are reviewed.
4. **Schema/RLS design:** create logical-to-physical schema map, ownership matrix, indexes, retention, server-only schemas, API grants and policy test cases. Review SECURITY DEFINER and Storage access carefully.
5. **Control plane and provider adapter:** authenticated API, webhook signature verification, idempotent payment event intake and reconciliation. Do not enable checkout until provider is approved.
6. **Entitlement engine:** transactional membership transitions, immutable periods/events, cancellation/expiry/refund/dispute semantics and exact creator scope.
7. **Media foundation:** upload reservations, private staging, durable queue, workers, validation/processing, Telegram adapter, origin mapping and removal pipeline.
8. **Protected delivery:** gateway session issuance, per-Range/segment authorization, download gate, revocation and safe cache policy.
9. **Member and creator UI:** only after API contracts stabilize; wire offer, checkout, My Memberships, private catalogue, player, Creator Studio and clear recovery states.
10. **Financial reporting and operations:** ledger, creator earnings, payout workflow and moderation/rights operations only after business/legal/provider decisions.
11. **Separate explicit release gate:** PoC results, security review, owner approval, migration review, deployment/rollback plan and later authorized testing. This audit does not authorize those actions.

## 9. Open decisions that block implementation

### Commercial and payment
- Launch market(s) and currency/currencies.
- Fixed-duration pass, recurring subscription or both.
- One active offer per creator for v1 versus multiple plans.
- Price, platform fee, provider fee treatment and creator share.
- Payment provider and webhook/reconciliation capabilities.
- Cancellation timing, renewal failure, grace period, refunds, chargebacks and disputes.
- Tax, KYC, payout eligibility and payout rails.

### Media and infrastructure
- Hosted versus self-hosted Telegram Bot API, or Telegram archive plus separate delivery cache.
- Whether Telegram retrieval supports required seeking/range semantics through the chosen gateway.
- Control-plane/gateway/worker hosting, region, availability, backups and operational ownership.
- Temporary staging provider and retention.
- Max source size/duration, codecs, rendition profile, quotas and concurrency.
- Download policy defaults and response behavior after revocation mid-transfer.
- Whether playback progress is stored at all, and if so its privacy and retention.
- Moderation/rights review staffing, escalation and evidence retention.

### Product policy
- Public library discoverability and creator eligibility.
- Membership offer version-change behavior.
- Whether creators can publish automatically after processing or require manual review (manual publication remains the conservative initial recommendation).
- Creator/member support and refund dispute contact path.

No values should be guessed or embedded in schema defaults before approval.

## 10. Explicit non-goals and change controls

- No videos in Home, Following, Discover or Saved.
- No merging View Once claims with creator memberships.
- No groups, chatrooms, shared spaces or multi-account rooms.
- No admin panel or administrator membership grants in this phase.
- No boost-credit/token wallet or payment-funded boost economy.
- No fake earnings, withdraw buttons or unsupported payout promises.
- No public previews or direct Telegram URLs in v1.
- No migrations, Edge Function deployments, Telegram bot setup, provider setup, tests, production data changes, PR merges or production release as part of this audit.

## 11. Readiness conclusion

**Architecture planning: substantially mapped. Implementation readiness: blocked on commercial decisions, hosting/media PoC, threat model and physical schema/RLS design.**

The next sensible artifact is a short owner-decision register that resolves the commercial and operational choices in Section 9. Once those are approved, prepare the media PoC plan and detailed schema/RLS/API contracts. Do not start building the full library against guessed prices, payment semantics, media limits or unproven Telegram delivery behavior.
