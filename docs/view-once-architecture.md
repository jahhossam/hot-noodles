> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# View Once — Architecture and Security Specification

**Status:** Proposed design; not implemented or approved for production  
**Scope:** Ephemeral video status only. Ordinary Home, Following, Discover and Saved feeds remain photo-only.  
**Parent roadmap:** Phase 6  
**Dependencies:** Existing authentication/profile access; separately approved media delivery; Phase 3 boost-accounting design before status boosts are enabled.

## 1. Product invariants

- A status cube belongs to one individual account. No groups, shared rooms or chatrooms.
- A cube can contain at most six independently published clips.
- Each clip is no longer than 10 seconds and expires exactly 12 hours after its own publication timestamp. Adding a clip never extends another clip's expiry.
- The cube thumbnail is always the owner's profile picture. A creator-selected representative frame is used only inside clip management/viewer surfaces.
- Each viewer gets one completed playback per clip. A completed clip is unavailable to that viewer even if the owner later adds another clip to the same cube.
- A viewer's cube remains visible while at least one unexpired clip is still available to that viewer. Once all currently available clips have been consumed or expired, remove the cube from that viewer's rail. The owner retains management visibility until expiry.
- No download control and no ordinary-feed video surface.
- Replies are private and owner-directed: visible only to the clip owner and the sender.
- Browser/PWA capture prevention is best effort only. Never promise screenshot or screen-recording prevention.

## 2. Core domain model

Suggested logical records; final physical schema depends on the media proof-of-concept and RLS review.

### view_once_clips
- id UUID primary key.
- owner_id UUID, references the owning profile.
- published_at server timestamp, assigned only when publication succeeds.
- expires_at server timestamp, immutable and constrained to published_at + 12 hours.
- duration_ms integer, validated server-side and no greater than 10,000.
- media_object_id or private staging reference; never a public URL or client-visible storage identifier.
- cover_frame_ref private, derived thumbnail/frame reference; not the rail avatar.
- status constrained to uploading, processing, published, failed, expired, deleted.
- created_at and updated_at.

### view_once_views
- clip_id, viewer_id composite uniqueness.
- state: claimed or consumed.
- claim_id random server-issued identifier.
- claim_expires_at short lease expiry.
- last_acknowledged_position_ms monotonic playback progress.
- consumed_at server timestamp, null until completion.
- device_session_hash server-side opaque binding; do not store raw device fingerprint.
- Unique (clip_id, viewer_id) prevents more than one consumed record per viewer.

### view_once_replies
- id, clip_id, owner_id, sender_id, text/body payload, timestamps, moderation/deletion state.
- RLS permits reads only by owner_id and sender_id; sender must have had access to the clip under the applicable status rules.
- No public comment feed, no other-viewer visibility, and no group messaging semantics.
- Notification delivery is out of scope while in-app notifications remain deferred. Replies can be surfaced in the owner's private status-management/replies area.

The owner/cube relationship can be derived from unexpired clips; avoid a separate mutable cube counter unless profiling demonstrates a need.

## 3. One-view claim and completion protocol

A database transaction or server-side RPC must own claim/consume transitions. Client-side flags are presentation only.

1. Viewer requests to open a clip. Server checks authentication, owner/profile visibility, clip publication state, expiry and whether this viewer has already consumed it.
2. Server atomically creates or renews a short-lived claim lease. A second active device/session cannot claim the same clip concurrently. A consumed clip is rejected.
3. Only after claim success does the media gateway issue a short-lived, viewer-bound playback grant. Rendering a card, fetching metadata, loading a cover frame or buffering does not consume the view.
4. Player sends throttled, monotonic playback progress acknowledgements while visible and actively playing. Seeking must not allow acknowledged progress to move backwards.
5. Completion is accepted only through a server-side finalize operation after the player reports reaching the end threshold (proposed threshold: at least 95% of media duration, with final playback acknowledgement). Server rechecks lease ownership and expiry, then atomically changes the view record to consumed.
6. Replays are denied after consumption. Viewer rail is refreshed from server-derived availability.

### Interruption and race behavior

- **Temporary network loss:** lease remains active briefly. Client may reconnect and resume from last server-acknowledged position while the lease is valid. If lease expires, a new claim may be acquired and playback resumes from acknowledged progress; already acknowledged portions are not intentionally replayed.
- **App backgrounded or player hidden:** pause playback and stop progress acknowledgements. Do not mark consumed.
- **App closed/crashed:** no completion is inferred. Lease expires; a later claim resumes from the last acknowledged position.
- **Concurrent devices/tabs:** one active lease per (clip_id, viewer_id). A second session receives an already-open response or may take over only after lease expiry; takeover invalidates the old claim.
- **Explicit skip/close before completion:** do not consume. Release lease where possible; otherwise allow it to expire.
- **Owner deletes or clip expires during playback:** revoke further media access and reject finalization. Remove it from the rail.
- **Client claims completion dishonestly:** service can validate claim, duration and monotonic acknowledgements, but cannot prove human attention or prevent a modified client from simulating playback. Treat one-view as a replay/access policy, not proof that a person watched every frame.
- **Expiry:** all operations compare against server time. No client clock is authoritative.

The proposed 95% threshold and resume semantics are implementation defaults and should be confirmed before coding. They avoid consuming a view on a short interruption while preventing completed replays.

## 4. Upload, processing and publication

- Accept only authenticated owner uploads; enforce the six-active-clip cap atomically at publication time.
- Validate actual decoded duration, container, codec, dimensions, frame rate and file size server-side. Do not trust filename, MIME header or client-reported duration.
- Reject clips longer than 10 seconds. Apply a strict initial byte-size ceiling after device/network profiling; do not guess a limit before profiling.
- Upload into a private quarantine/staging location. Do not make the clip visible until processing, validation and publication succeed.
- Strip unnecessary metadata, including location metadata, transcode to a mobile-compatible playback profile, and create a separate private representative-frame image.
- Assign published_at and expires_at only after processing and publication succeeds. Failed uploads do not consume a slot indefinitely and do not start an expiry clock.
- Keep each clip's expiry immutable. A new clip creates a new record and a new 12-hour expiry.
- Expiry/deletion cleanup must revoke grants and remove staged/origin bytes and derived covers according to the approved retention policy.

## 5. Media delivery decision gate

Do not store reusable public video URLs in posts, media_objects public paths or profile data.

Evaluate two candidate paths with a proof-of-concept before choosing:
1. **Transient relay:** authenticated gateway streams bytes from an ephemeral origin without exposing origin identifiers or reusable URLs.
2. **Encrypted temporary staging:** private encrypted objects with short TTL, viewer-bound access grants, explicit deletion, cache controls and documented backup exclusions.

The design review must compare Android Chrome/PWA playback reliability and seeking; range requests, buffering, startup latency and mobile-network interruption; concurrent viewers, bandwidth cost and regional latency; expiry enforcement, revocation and deletion guarantees; and whether infrastructure logs, CDN caches, backups or crash tooling can retain media or access tokens.

No media provider or storage architecture is selected by this document. If reliable delivery cannot meet retention requirements, do not ship View Once until a safe delivery path exists.


## 5A. Media-delivery feasibility findings (research, December 2026)

### Telegram Bot API — rejected for live playback

Telegram remains a possible private archive/origin experiment, but the standard hosted Bot API is not approved as the View Once playback origin:

- The official Bot API currently documents a 20 MB maximum for bot downloads through `getFile`.
- Standard bot uploads are documented up to 50 MB for video/document payloads.
- A `getFile` download URL is guaranteed valid for at least one hour. It is a bearer-style URL containing the bot token in its path and is not a short, viewer-bound grant.
- Telegram's self-hosted Bot API server documents unlimited downloads and uploads up to 2,000 MB, but requires us to operate additional infrastructure. It does not itself provide per-viewer claim checks, immediate revocation, or View Once semantics.

Therefore: do not expose Telegram file URLs to clients, and do not use Telegram as the live playback endpoint. Reconsider it only as a private archive/origin if a separately operated gateway can securely mediate every access and the proof-of-concept demonstrates reliable deletion and delivery.

### Supabase Storage — viable proof-of-concept candidate, not yet approved

Current Supabase documentation confirms:
- Private buckets enforce access control through Storage RLS for downloads.
- Storage supports HTTP byte-range requests (206 Partial Content), which is necessary for media seeking/streaming.
- Signed URLs are not suitable for strict View Once revocation: individual signed URLs cannot be revoked; CDN cache behavior can outlive token expiry, and object deletion/cache invalidation can take up to 60 seconds to propagate.

Candidate experiment:
1. Keep status media in a dedicated private bucket, never a public bucket.
2. Do not issue Storage signed URLs. Use authenticated requests with the viewer's Supabase access token.
3. Add a Storage RLS policy that permits a media-object read only when the authenticated viewer owns a currently valid, unconsumed claim for that exact clip and the clip remains published and unexpired. The claim check must be server-authoritative; no client metadata can grant access.
4. Fetch only the selected clip after the claim succeeds. For the initial short-clip proof-of-concept, test a bounded authenticated fetch into a memory-backed Blob URL, then revoke the Blob URL and abort outstanding requests when the viewer closes or loses access. Do not persist the Blob or place it in a service-worker/offline cache.
5. Test authenticated range requests separately. If native video playback requires a URL without an Authorization header, do not replace the design with a long-lived signed URL; evaluate a narrowly scoped gateway instead.
6. Set and verify no-store/no-cache behavior at the object response, browser, service-worker and any proxy layer. Confirm actual response headers and CDN behavior rather than assuming request headers alone control every cache.
7. Treat full delivery to a browser as disclosure of the media bytes to that device. Revoking access can stop future authorized requests, but cannot erase bytes already received or prevent a modified client from copying them.

This approach is a proof-of-concept, not a guarantee against screenshots, screen recording, devtools, memory extraction or external cameras.

### Supabase plan and processing constraints

The connected project is currently on the Free plan. Current published limits list 1 GB Storage and 10 GB bandwidth/egress (5 GB cached plus 5 GB uncached). These are small pilot quotas, not a basis for assuming high-volume video delivery will remain free.

Hosted Edge Functions currently list 256 MB memory, 2 seconds CPU time, and a 150-second wall-clock limit on the Free plan. They are appropriate for short authorization/control operations, not a dependable general-purpose video transcoding pipeline or a high-throughput long-lived media proxy. Video validation/transcoding must be proven with a suitable managed processor or a separately operated worker before implementation. Do not attempt to run FFmpeg-style processing inside a request handler.

### Decision status

- **Rejected:** Telegram hosted Bot API as the direct View Once playback origin.
- **Candidate for proof-of-concept:** Supabase private Storage + authenticated viewer/claim RLS + short-lived in-memory client delivery.
- **Not approved:** Supabase signed URLs as View Once grants; public buckets; a direct Telegram download URL; an Edge Function acting as a general video proxy/transcoder.
- **Open proof-of-concept gates:** Android Chrome playback and seeking; authenticated Range behavior; RLS evaluation on every request; cache headers and CDN behavior; abort/reconnect; concurrent claims; measured clip sizes and mobile-network startup; storage/egress cost; prompt expiry/deletion; trusted server-side duration/codec validation.
- No provider is selected for production until those gates are demonstrated. Testing of the live app remains postponed; this is a future isolated media proof-of-concept, not a request to run the deferred product test suite.

## 6. Security and privacy controls

- Private media origin; no public buckets, public paths or permanent signed URLs.
- Short-lived grants bound to authenticated viewer, clip, claim and expiry. Revalidate on every new stream/session and on range requests.
- No video bytes, tokens, signed URLs, private object identifiers or origin identifiers in client analytics, logs, crash reports or shared caches.
- Use Cache-Control: no-store where applicable; disable service-worker caching for status media; prevent media from entering offline caches.
- Avoid preloading all clips. Fetch only metadata/cover thumbnails for rail; fetch the selected clip after explicit open/claim.
- Pause and abort delivery when playback closes, app backgrounds or lease is revoked.
- Rate-limit upload, claim, reply and report operations. Apply moderation and abuse reporting with privacy-aware evidence retention.
- Enforce private-account audience access on the server, not only by hiding cubes in React.
- Avoid logging reply body content or sensitive media references.
- Use least-privilege service credentials and server-only secrets.

### Capture limitation

Web applications cannot reliably block screenshots, screen recording, external cameras or modified clients. Browser/PWA measures may deter casual saving but are not a security boundary. A future native Android wrapper may use secure-window flags to reduce ordinary OS capture paths, but even that cannot stop external cameras or every capture route. The UI must not claim otherwise.

## 7. Rail and viewer UX behavior

- The left-edge cube rail overlays the feed and does not reserve feed layout width.
- Rail has an independent scroll container, touch gesture handling and focus order. It must not capture gestures intended for the feed.
- Cube avatar is the owner's profile picture; if missing, show a deterministic initials fallback.
- Glow animation must respect the account's reduced-motion preference and the OS preference in System mode.
- Tapping a cube opens an immersive status viewer. Provide clear owner identity, clip progress, close action and clip-to-clip navigation.
- Prevent swipe navigation from accidentally triggering boost or reply gestures. Gesture arbitration must distinguish tap/double-tap, horizontal navigation, vertical rail scrolling and reply input.
- After a clip is consumed, update viewer progress and cube availability from the server. When no unconsumed, unexpired clips remain, animate the cube away and remove it from the rail.
- The owner can inspect active clips, expiry countdowns, selected cover frames and private replies. Owner preview/management must not mark their own clips as viewer-consumed.

## 8. Boost and replies dependencies

- Status boost gesture follows the product rule: double-tap anywhere on the visible status surface begins boost input; continued intentional taps/hold may register repeated units until release, with immediate tap-position feedback.
- Do not ship status boosting with client-only increments or an unbounded request per tap. It depends on Phase 3 server-authoritative batching, idempotency, retry/reconciliation and a settled funding model. The credits/token wallet and administrator economy controls remain deferred to the future Admin Panel/business-systems phase.
- Provide an explicit accessible boost control for users who cannot or do not use gestures.
- Replies are private owner-directed messages, not public comments. Only sender and clip owner can read them. Define block, report, deletion and retention behavior before enabling replies. Notifications remain deferred; do not silently add a notification system as part of this feature.

## 9. Required implementation sequence

1. Approve this interaction/security specification and settle the proposed interruption/completion semantics.
2. Complete a media-delivery proof-of-concept and document the chosen origin, gateway, TTL, cache and deletion model.
3. Review threat model, RLS/RPC boundaries, storage permissions, logging and moderation/abuse paths.
4. Implement schema and server-side claim/finalize/expiry operations in a draft PR only.
5. Implement private upload/processing and gateway delivery in a draft PR only.
6. Implement rail, viewer, owner management and private replies against the approved API.
7. Integrate boost only after the Phase 3 authoritative accounting design is available.
8. Stage migrations/functions; do not apply migrations, deploy functions, merge or release without explicit owner approval.
9. Testing remains postponed until the owner explicitly reopens it.

## 10. Explicit non-goals

- No video posts in Home, Following, Discover or Saved.
- No video autoplay in ordinary feeds.
- No groups, shared rooms, group chats or chatrooms.
- No download button for View Once.
- No claim of guaranteed screenshot/screen-recording prevention.
- No persistent creator library semantics; that is a separate Phase 7 feature.
- No wallet, credit purchase, verification application or administrator console in this phase.
