> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Media Infrastructure Decision

**Status:** Agreed architectural direction; not production-approved  
**Decision date:** 2026-12-23  
**Scope:** View Once ephemeral clips and the persistent exclusive-member creator video library  
**Applies to:** Phase 6 (View Once) and Phase 7 (private creator library) in `docs/product-ux-build-roadmap.md`

This document records the owner's decision to separate the two media systems. It supersedes any earlier wording that treated the provider split itself as undecided. It does **not** claim that either delivery path has passed a proof-of-concept or is ready for production.

## 1. Decision at a glance

| Media product | Storage/origin direction | Access authority | Client delivery |
|---|---|---|---|
| View Once | Supabase private Storage, dedicated bucket | Hot-noodles backend + authenticated viewer-specific claim; Storage RLS as an enforcement layer | Authenticated, short-lived access; no public bucket or reusable signed URL |
| Exclusive-member private video library | Private Telegram channel controlled by a server-side bot | Hot-noodles backend checks the creator's current exclusive-member entitlement on every playback/download request | Protected Hot-noodles media gateway; Telegram identifiers and file URLs never reach clients |

The two systems remain separate. View Once clips are ephemeral, short, one-completion-per-viewer media. The creator library is persistent media for entitled members and may support longer playback and creator-authorized downloads.

Both remain outside the ordinary Home, Following, Discover and Saved photo feeds. No groups, shared rooms or chatrooms are introduced.

## 2. View Once — Supabase private Storage

### 2.1 Agreed direction

- Store clips in a dedicated **private** Supabase Storage bucket, separate from ordinary post media and the creator library.
- Use server-issued clip/view claims. The server checks authentication, profile visibility, publication state, expiry and whether the viewer has already consumed the clip.
- Enforce access with Storage RLS where possible, checking that the authenticated viewer has a currently valid claim for the exact clip and that the clip remains published and unexpired.
- Do not issue public URLs or reusable signed URLs as View Once playback grants.
- Fetch only the selected clip after a successful claim. Do not preload all clips in a cube.
- Avoid persistent browser, service-worker, offline or shared caching. Abort outstanding delivery and revoke the in-memory object URL when the viewer closes or loses access.
- Clip completion, not rendering, preloading or buffering, consumes the one view. The claim/complete state remains server-authoritative.

### 2.2 Delivery options to prove

The proof-of-concept must compare:

1. Authenticated HTTP Range requests directly to the private Storage object, with the viewer's Supabase access token and RLS evaluated for each request.
2. A bounded authenticated fetch into an in-memory Blob URL for clips of the measured maximum size. This is simpler but downloads the entire clip before playback and may increase startup delay and data use.
3. If native media playback cannot reliably attach authorization headers or enforce access on every range request, a narrowly scoped authenticated media gateway. Do not silently fall back to a long-lived signed URL.

Verify actual response headers, CDN behavior, browser caching, service-worker exclusions, abort/reconnect, seeking, concurrent claims, expiry and deletion. A browser receiving the bytes has received the media: server revocation cannot erase bytes already delivered or prevent copying by a modified client.

### 2.3 Product constraints remain

- Maximum six clips per owner's active cube.
- Maximum 10 seconds per clip.
- Each clip expires independently 12 hours after successful publication.
- Each viewer can complete each clip once.
- No View Once download control.
- Best-effort capture deterrence only; no claim that a browser/PWA can guarantee screenshot or screen-recording prevention.

## 3. Exclusive-member creator library — Telegram private origin

### 3.1 Agreed direction

- Use a private Telegram channel/chat as the creator-media archive/origin, controlled only by a server-side bot.
- Keep the bot token, channel identifier, Telegram file identifiers and Telegram download URLs exclusively on the server.
- The Hot-noodles backend is the authority for creator ownership, current exclusive-member entitlement, creator download permission, account blocks and media availability.
- A viewer never receives a Telegram URL or Telegram file identifier. The backend authorizes each playback or download request and delivers bytes through a protected media gateway.
- The library remains persistent until the creator removes the item or an approved retention/deletion rule applies. It is not View Once and is never part of the ordinary photo feed.
- Download permission is creator-controlled per video (and may have an account default). When disabled, the server denies download even if a client manually constructs a request. When enabled, only currently entitled members may use the protected download path.

### 3.2 Telegram Bot API limitation — important

The standard hosted Telegram Bot API documents a 20 MB maximum for bot downloads through `getFile`, while standard bot uploads are documented up to 50 MB. This is not sufficient to assume reliable long-video delivery.

Telegram's self-hosted Bot API server documents unlimited downloads and uploads up to 2,000 MB, but it requires us to operate additional infrastructure. It does not automatically provide Hot-noodles membership authorization, viewer-bound grants, byte-range streaming, seeking, immediate revocation or a production media gateway.

Therefore:

- Do not assume the standard hosted Bot API can deliver every library video.
- Before implementing the library, prove whether the intended video sizes can be uploaded, retrieved and streamed reliably.
- Evaluate the self-hosted Bot API server if standard download limits block the intended library sizes; include its hosting, security, monitoring and maintenance costs.
- Test HTTP Range support, seeking, resumable playback, concurrent viewers, throughput, startup latency and delivery reliability through the proposed gateway.
- If Telegram cannot meet these requirements, keep it as an archive/origin only and seek explicit approval for a separate delivery layer. Do not quietly switch the storage provider.

### 3.3 Protected gateway requirements

The gateway must:

1. Authenticate the Hot-noodles user.
2. Check the creator's current exclusive-member entitlement and applicable grace/cancellation rules.
3. Check creator download permission separately from playback permission.
4. Check that the video still exists, is published and is available to that viewer.
5. Support byte ranges and seeking without exposing Telegram origin details.
6. Apply rate limits and concurrency controls.
7. Stop authorizing new requests when membership expires, the creator removes the video, or the viewer is blocked. Define what happens to an already-open stream and enforce a short revalidation interval.
8. Keep Telegram credentials, file IDs, channel IDs, delivery URLs and access tokens out of client code, logs, analytics and crash reports.

A protected gateway is not an absolute copy-prevention mechanism. If a member is allowed to download a video, they can retain and redistribute that copy.

## 4. Shared account and entitlement layer

- Supabase remains the application identity and authorization database.
- View Once claims are distinct from exclusive-member entitlements. Watching a status must never grant library access.
- Following an account does not grant exclusive-member access.
- Membership billing, renewals, cancellation, grace periods, refunds, disputes, creator controls and administrator operations must be designed before paid library access is enabled. The current app does not yet have a complete membership/payment system.
- The backend must fail closed when entitlement status cannot be established.
- Do not trust client profile metadata, hidden UI controls or locally cached membership flags as authorization.

## 5. Supabase Free tier — development and pilot capacity

The connected Hot-noodles project is currently on Supabase Free. The published Free allowances relevant to this design are:

- 1 GB Storage.
- 5 GB cached egress and 5 GB uncached egress (10 GB combined only if both separate allowances are fully used).
- Hosted Edge Functions have limited compute/memory/time and are appropriate for short authorization/control operations, not a general-purpose high-throughput video proxy or transcoding pipeline.

These limits are suitable for development and a deliberately small pilot, not a promise of smooth playback at public scale.

### Illustrative capacity only

Assume a compressed View Once clip averages 3 MB:

- 1 GB of storage holds roughly 330 such clips before thumbnails, metadata and other app media.
- 5 GB in either egress pool represents roughly 1,700 full clip deliveries.
- If both cached and uncached pools are fully consumed, the combined theoretical total is roughly 3,400 deliveries.

These are arithmetic estimates, not guaranteed playback capacity. Actual use varies with encoding, retries, seeking, caching, other app traffic and Supabase's quota accounting. A single clip viewed by many people consumes bandwidth for each delivery. Other app images and files also use the same project quotas.

### Performance expectation

Supabase Free may feel smooth during development and a small, low-concurrency pilot if clips are compressed, lazy-loaded and served efficiently. It cannot guarantee consistently smooth playback under larger concurrent demand, nor can the quota support unlimited growth. Shared compute, network conditions, regional routing, browser behavior and authenticated Range support all affect playback.

Do not build the product around the assumption that View Once video will remain free. Before public launch or meaningful growth, measure real clip sizes, startup time, rebuffering, seeking, concurrent delivery and monthly egress, then budget for a paid Supabase plan or a dedicated media delivery layer as evidence requires.

Supabase Edge Functions should handle short authorization and state transitions. Do not run FFmpeg/transcoding or a long-lived high-throughput video proxy inside an Edge Function. Use a suitable managed media processor or separately operated worker when transcoding is required.

## 6. Required proof-of-concept gates

### View Once / Supabase
- Android Chrome playback on realistic mobile connections.
- Authenticated Range requests and seeking.
- Storage RLS evaluation for every relevant request.
- Correct no-store/cache behavior across Storage, CDN, browser and service worker.
- Fast startup for measured compressed clip sizes.
- Abort, reconnect, lease expiry, concurrent claim and multi-device behavior.
- Server-side duration/codec validation.
- Prompt expiry/deletion and storage/egress measurement.

### Creator library / Telegram
- Upload and retrieval for representative long-video sizes.
- Standard Bot API versus self-hosted Bot API decision based on actual size limits.
- Gateway streaming, HTTP Range, seeking and resume.
- Concurrent viewers, throughput, regional latency and failure recovery.
- Membership expiry and creator revocation during playback.
- Creator-authorized download path and server-side denial when disabled.
- Hosting, maintenance, storage, bandwidth and gateway operating cost.

No proof-of-concept is being run in this documentation step. The user's general app testing remains postponed.

## 7. Implementation order and change controls

1. Keep this provider split as the agreed target architecture.
2. Specify the View Once state machine, claim lease, completion, interruption and replay rules.
3. Specify exclusive-member entitlements and the library's membership lifecycle before building paid access.
4. Design the two media gateways/contracts independently; share identity and authorization primitives only where safe.
5. Run isolated media proof-of-concepts only when explicitly authorized; these do not reopen the postponed app-wide testing phase.
6. Stage schema, policies, functions and application code in draft PRs only.
7. Do not apply Supabase migrations, change live policies/data, deploy Edge Functions, merge PRs or release without explicit authorization.

## 8. Explicit non-goals

- No video posts or autoplay in ordinary feeds.
- No groups, shared spaces or chatrooms.
- No Telegram URLs, file IDs, channel IDs or bot credentials in client applications.
- No public View Once bucket or reusable signed URL.
- No View Once download button.
- No assumption that browser capture can be prevented.
- No claim that the current Supabase Free tier is sufficient for production-scale video.
- No assumption that exclusive-member billing or entitlements already exist.
