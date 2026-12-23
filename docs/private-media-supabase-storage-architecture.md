# Hot-noodles Private Media — Supabase Storage Architecture

**Status:** Owner-approved initial provider direction; architecture only, not production-approved  
**Decision date:** 2026-12-23  
**Scope:** View Once clips and the persistent exclusive-member creator video library

## 1. Owner decision

Telegram is removed from the initial Hot-noodles private-media hosting architecture. Supabase private Storage is the initial storage provider for both View Once and the creator library.

This is a provider decision, not approval to create buckets, change production, run a proof of concept, spend money, implement features, or deploy infrastructure. The user currently has a zero-dollar budget; preparation must remain zero-cost until a separately approved proof-of-concept can be run without paid resources.

The storage layer must be provider-independent. Keep an internal media-provider adapter boundary so a later measured migration to Cloudflare R2 or another suitable object store remains possible without changing product authorization semantics.

## 2. Two separate media products

| Concern | View Once | Creator Library |
|---|---|---|
| Storage | Dedicated Supabase private bucket, not yet created | Separate dedicated Supabase private bucket, not yet created |
| Lifetime | Each clip expires 12 hours after its own publication | Persistent until creator removal or approved retention action |
| Authorization | Viewer-specific claim; one completed view per viewer/clip | Current entitlement for the specific creator, plus video publication and restriction checks |
| Playback | Short clip, no download control | Protected playback; download only when creator enables it per video |
| State | Claim, progress, completion, expiry | Upload, processing, publication, playback session, removal |
| Gateway | Direct authenticated Storage Range access only if proven; otherwise narrow gateway | Protected gateway expected unless authenticated Storage Range authorization is proven to satisfy per-request entitlement and revocation |

Do not merge View Once claims with creator memberships. Following never grants creator-library access. Neither product appears as video in ordinary Home, Following, Discover or Saved feeds; those feeds remain photo-only.

## 3. Supabase storage layout

After the isolated proof-of-concept and explicit implementation approval, create separate private buckets for:
- View Once ephemeral clips.
- Creator-library originals and approved playback derivatives.
- Temporary upload staging, if the selected resumable-upload design requires a separate staging bucket.

Do not reuse the existing image-only `private-media` bucket. Do not use the public `profile-avatars` bucket for private media. Bucket names, limits, object-key conventions, lifecycle rules and policies must be reviewed before creation.

All objects remain private. No public bucket, permanent public URL or reusable signed URL is an authorization mechanism. The browser receives only opaque application media IDs and narrowly scoped playback sessions. The backend resolves those IDs to provider/object references from server-controlled records.

## 4. Control plane and delivery gateway

Supabase Auth and Postgres remain the identity and control plane. The backend derives the actor from a verified Auth session; clients cannot assert owner, membership, claim or permission state.

The gateway is a separate runtime from Supabase Edge Functions when long-lived streaming, HTTP Range, abort handling or high-throughput byte delivery is required. Edge Functions should perform bounded authorization/state operations, not long-lived video proxying or transcoding.

For every playback request and every Range/segment request, the server must:
1. Authenticate the viewer.
2. Resolve an opaque internal media ID to a server-controlled Supabase object reference.
3. Check publication, deletion, moderation and account restrictions.
4. For View Once, check the viewer's active claim generation and clip expiry.
5. For Creator Library, check current entitlement for the exact creator and item, plus download permission when applicable.
6. Enforce bounded sessions, concurrency, rate limits and abort/revocation behavior.
7. Stream the requested bytes with correct Range semantics and private/no-store cache policy.

Never accept arbitrary bucket names, object paths or origin URLs from clients. Never expose service-role keys, storage credentials, object keys or reusable media URLs. Recheck authorization for each Range/segment request; a session handle is not a permanent entitlement.

## 5. Upload and media processing

Creator uploads use private staging and a server-confirmed resumable upload/session state. The server validates actual bytes, container, codec, duration, size and checksum; browser MIME labels and client-supplied metadata are hints only.

A dedicated worker/queue performs media probing, optional transcoding, thumbnail generation, storage promotion, verification and cleanup. Do not run FFmpeg or long-running processing in Supabase Edge Functions. Publish only after the final private object and metadata are verified.

View Once uploads use a separately bounded path with server-side duration validation, per-clip expiry and cleanup. Uploading a new clip must not extend older clips' expiry.

## 6. Provider abstraction and migration path

Define a provider adapter with operations equivalent to:
- create/reserve private upload;
- receive or complete upload;
- inspect object metadata;
- read a byte range;
- copy/promote between private staging and final storage;
- delete and verify deletion.

Application authorization must depend on internal asset IDs and database state, not Supabase-specific object URLs. Provider adapters are server-only. A future R2 or other provider migration requires measured evidence (egress cost, latency, Range reliability, concurrency, availability) and a separately approved migration plan. Do not add a second provider now.

## 7. Performance, cost and proof gates

Supabase Free is a development/limited-pilot allowance, not a performance or scale guarantee. Actual performance depends on file size, encoding, network path, regional latency, authenticated Range behavior, CDN/cache behavior, concurrency and shared project egress.

Before public launch, measure on representative Android Chrome devices and mobile connections:
- time to first frame and startup failures;
- seeking and HTTP Range correctness;
- rebuffering and completion;
- concurrency and throughput;
- authorization latency and revocation behavior;
- storage, cached/uncached egress and total monthly cost.

Do not sacrifice required playback performance merely to remain free. Equally, do not purchase a paid branch, plan, VPS or other resource before a zero-cost design review and a separately authorized proof-of-concept establish what is needed. If measured performance or cost is unacceptable, compare an alternate object store and dedicated delivery layer before spending.

## 8. Security and product limitations

- View Once: maximum six active clips per owner, maximum ten seconds each, independent 12-hour expiry, one completed view per viewer/clip, no download action.
- Creator Library: private catalogue metadata and thumbnails remain hidden until the applicable access rule permits them; following does not unlock access; downloads default off and are checked separately.
- Keep media bytes, object keys, bearer tokens and playback grants out of logs, analytics, crash reports and shared caches.
- Browser/PWA capture deterrence is best-effort only. Once bytes reach an authorized client, the platform cannot guarantee prevention of copying, modified clients or external-camera capture.
- Revocation blocks new requests; it cannot erase bytes already delivered or guarantee immediate termination of bytes already buffered by a client.

## 9. Explicit exclusions and gates

No payment, checkout, creator earnings, payouts, wallets or credits are included; all financial systems remain deferred to the final business-systems phase. No groups, chatrooms, video feed, badges or boost-token economy are introduced. Notifications remain deferred.

No bucket, policy, table, migration, Edge Function, gateway, worker, queue, test, proof-of-concept, paid resource, deployment, PR merge or production setting is changed by this document. The previously postponed app-wide testing remains postponed. The media PoC requires its own explicit authorization and must not incur unapproved cost.

## 10. Superseded Telegram design

Telegram is not part of the initial hosting, upload, archive, delivery, gateway or worker architecture. Existing Telegram-specific design documents are historical and superseded by this decision. Telegram may be reconsidered only as a future provider option after an explicit owner decision; do not configure a bot, channel or Local Bot API server.
