# Hot-noodles — Exclusive Creator Library: End-to-End Member Experience

**Status:** Consolidated member product/UX and access contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related specifications:**
- `docs/creator-library-experience.md`
- `docs/creator-library-playback-and-download-experience.md`
- `docs/creator-library-audience-access-rules.md`
- `docs/creator-membership-entitlement-lifecycle.md`
- `docs/member-creator-membership-journey.md`
- `docs/creator-library-upload-and-publishing-pipeline.md`
- `docs/creator-library-moderation-and-rights-workflow.md`

This document consolidates the member's experience from discovering a creator's private library through joining, browsing, watching, downloading where permitted, returning later, and losing access. It reconciles the related specifications into one chronological journey and records unresolved decisions. It is a product/UX contract, not an implementation or a claim that membership, video delivery or downloads are active.

## 1. Product boundaries

- The feature is a persistent private video library belonging to one individual creator.
- The profile entry is **Download my private videos** (or an approved shorter label inside the library).
- The library is separate from View Once and from ordinary photo posts.
- Home, Following, Discover and Saved remain photo-only. Library videos never appear in those feeds.
- Following a creator, liking/boosting a photo or viewing a View Once clip never grants library access.
- Each membership is scoped to exactly one creator. There is no cross-creator entitlement.
- No groups, shared rooms, multi-account spaces, group chat or member-to-member sharing.
- Initially there are no public video previews.
- A video remains available while published and while the viewer has a valid entitlement, unless it is restricted or removed.
- Download permission is controlled per video by the creator and enforced by the server. Membership alone does not imply download permission.
- Bytes already delivered to a device cannot be recalled. The platform must not claim perfect DRM, copy prevention or screen-recording prevention.

## 2. End-to-end journey map

`Discover creator → Review offer → Join and verify payment → Open library → Browse catalogue → Select video → Authorize playback → Watch / optionally download → Return later → Renew, expire or lose access`

Every transition is server-authoritative where it affects entitlement or protected media. The UI may optimistically show local interaction feedback, but must never invent membership, publication or payment success.

## 3. Stage A — Discover a creator library

### Entry points
A visitor may arrive through:
- A creator's public profile library entry, when the creator has enabled discovery.
- A public photo post linking to the creator profile.
- A shared public creator profile or offer link.
- A future curated discovery surface, only if separately approved.

### What the visitor can see
- Creator's public identity and profile link.
- A clear indication that an exclusive library exists.
- Public offer name, description and benefits, if a valid offer is published.
- Price, currency, billing model, duration/renewal terms and refund/cancellation disclosures, when configured and approved.
- A clear explanation that membership grants access to this creator's library only.

### What remains private
- Video titles, descriptions, thumbnails and catalogue ordering.
- Processing/upload states.
- Private media identifiers, storage references and playback URLs.
- Member lists and private viewing activity.

No private catalogue metadata or thumbnails may leak through HTML source, search indexing, link previews, API payloads, caches or analytics.

### Discovery outcomes
- **Offer available:** show the offer detail and Join action.
- **No published offer:** show a neutral unavailable message; do not invent a payment CTA.
- **Offer paused/retired:** do not accept new joins; existing members retain access according to their valid entitlement periods and disclosed terms.
- **Creator/profile unavailable or private:** show a generic unavailable state without confirming private item existence.

## 4. Stage B — Review offer and join

Before checkout, show the exact creator, offer version, benefits, exclusions, amount, currency, billing type, duration or renewal interval, automatic renewal behavior, cancellation timing, refund policy and any download limitations.

The join sequence is:
1. Member selects Join.
2. App confirms creator identity and complete offer terms.
3. Backend creates an idempotent payment attempt.
4. Member completes checkout with the approved provider.
5. UI displays pending while the backend verifies authoritative provider evidence.
6. Only verified payment activates the entitlement.
7. Member receives confirmation and a direct Open library action.

A redirect, screenshot, user-entered reference or client callback is not proof of payment. A pending/unknown payment grants no library access. A delayed verification state must not encourage a duplicate payment before the original attempt is reconciled.

The member's My Memberships centre lists each creator membership independently. Membership status, payment history and cancellation of one creator must never affect another creator's membership.

## 5. Stage C — Open the library

On opening the creator's library, the backend resolves the viewer's entitlement for that exact creator.

### Access-state matrix

| State | Member experience | Catalogue/media access |
|---|---|---|
| Active entitlement | Open library | Permitted published catalogue |
| Cancellation scheduled, paid period still valid | Open library; show end date | Yes until entitlement ends |
| Payment pending/unknown | Show verification pending | No |
| Not a member | Show published offer/Join route | No |
| Expired | Show access ended and Rejoin if offer exists | No |
| Past due | Explain payment/access state under approved policy | No after valid period/grace ends |
| Suspended/revoked | Generic access-unavailable explanation | No |
| Creator/library unavailable | Generic unavailable state | No |
| Service/network failure | Retry; preserve navigation context | Fail closed |

Grace-period access is only available if a specific duration and policy are approved. A previously proposed three-day grace period is not approved and must not be hard-coded.

### Library landing page
For an eligible member, show:
- Creator identity and profile link.
- Membership/access status and paid-through date where relevant.
- Paginated catalogue of published videos.
- Creator-approved thumbnails, titles, durations and optional publication dates.
- Download availability indicator only when allowed for that exact video.
- Search/filter only when justified by library size and supported by server queries.
- Empty state when the creator has no currently published videos.

Load metadata and protected thumbnails only after authorization. Do not fetch full video bytes, create hidden playable media elements or preload all catalogue videos. Do not show fake view counts, popularity rankings or unavailable content teasers.

### Catalogue navigation
- Stable ordering: creator-defined order when set; otherwise the agreed default newest-first.
- Pagination/incremental loading with stable cursors.
- Preserve scroll position, search/filter and selected item when returning from a video.
- Loading, empty, stale, retry and end-of-list states.
- Selecting a catalogue item opens a dedicated player route/screen.

A library video is never opened as a feed card or inserted into Home/Following/Discover/Saved.

## 6. Stage D — Select a video and authorize playback

When a member selects a video:
1. Client requests a playback session for the internal item ID.
2. Server authenticates the viewer.
3. Server verifies current entitlement for the item's creator.
4. Server verifies the item is published, not removed/restricted, and the viewer/account is eligible.
5. Server issues a short-lived viewer/item/session-bound authorization handle.
6. Player requests media bytes only through the protected Hot-noodles gateway.
7. Gateway checks authorization for each new Range/segment request.

The browser must never receive Telegram bot credentials, private channel IDs, file IDs, origin URLs or permanent media URLs. Do not put bearer secrets in query strings, analytics, crash reports or referrer headers.

The exact media protocol (progressive HTTP Range or segmented streaming) remains subject to the isolated PoC. Do not ship a fallback that bypasses authorization or breaks reliable seeking.

## 7. Stage E — Dedicated playback experience

### Player layout
- Responsive player with stable aspect ratio and no unintended cropping.
- Creator identity and library context.
- Video title and optional description.
- Play/pause, timeline and elapsed/total time.
- Mute/volume and full-screen controls where supported.
- Captions when a valid track exists.
- Accessible control names and keyboard/screen-reader support.
- Download action only when allowed for the exact video and current member.
- Back navigation to the catalogue, preserving the previous position and filters.

Do not add public comments, public feed actions or automatic next-video playback to the initial player. Private owner-directed replies are not part of this persistent library playback contract unless separately designed.

### Playback states
- Authorizing.
- Loading/initial startup.
- Playing.
- Paused.
- Buffering.
- Reconnecting.
- Network unavailable.
- Session expired.
- Access revoked.
- Video removed/restricted.
- Playback ended.
- Media/gateway unavailable.

### Buffering and reconnect
- Use bounded retries/backoff; prevent retry storms.
- Preserve playback position through transient network interruption when entitlement remains valid.
- Resume only after fresh authorization.
- Cancel obsolete requests when the viewer leaves or selects another video.
- Pause when hidden/backgrounded in the initial release.
- No offline playback or background playback promise.
- No automatic full-file download to recover from a transient error.
- Respect device data-saving and accessibility preferences where supported.

### Seeking and request authorization
- Progressive delivery must implement correct HTTP Range/206 semantics; segmented delivery must authorize each segment.
- Every new Range/segment request must be authorized against current entitlement and item status.
- A previously authorized request must not authorize arbitrary later ranges after revocation.
- Bound concurrent requests and long-running response duration.
- If access is revoked, do not resume playback even if bytes are locally buffered beyond the permitted bounded response window.

## 8. Stage F — Download when explicitly permitted

Downloads are an optional per-video creator permission, default off.

A download can start only if:
- Viewer is authenticated.
- Current creator-specific entitlement is valid.
- Video is published and unrestricted.
- Creator enabled downloads for that exact video.
- Account/safety policy permits the action.

When disabled, hide or clearly disable the action and explain that downloads are not enabled by the creator. Do not imply that membership includes every download.

When enabled:
1. Client requests a download session.
2. Server rechecks entitlement and item-level permission.
3. Gateway delivers the file through a protected, authorized path.
4. Client displays progress, retry and cancel states.
5. Server records a safe download event without logging credentials or media secrets.

A device preference such as “confirm before downloading” may control whether the client asks before starting, but cannot override creator permission. The platform cannot prevent a member from copying bytes once delivered or recording playback externally.

No permanent public signed URLs, Telegram links or offline library cache. Retention and local file behavior must be disclosed accurately.

## 9. Stage G — Return later and manage library access

The member can return from:
- Creator profile.
- My Memberships.
- A saved private navigation shortcut only if separately approved; do not create a public bookmark that leaks protected details.

On return:
- Re-authenticate/refresh session as required.
- Recheck current entitlement.
- Reload protected catalogue metadata and thumbnails.
- Restore catalogue scroll position when still authorized.
- Do not rely on a stale local membership flag or cached protected content.

Membership status and library access are distinct from content availability. An active member may see fewer items if the creator removes a video or moderation restricts it.

## 10. Stage H — Expiry, cancellation, refund and access loss

### Cancellation
For recurring billing, cancelling renewal normally preserves access until the paid-through date if that is the disclosed policy. Show the effective date and confirm only after provider/server acceptance. Cancellation is not an immediate refund.

For fixed-duration access, explain that there is no recurring renewal to cancel unless the approved offer says otherwise.

### Expiry
When the authoritative entitlement period ends:
- Deny new catalogue metadata, thumbnail, playback and download requests.
- End/revoke sessions according to bounded transfer policy.
- Show access ended and a Rejoin route if the offer remains available.
- Preserve only the payment/membership history permitted by retention policy.

### Refund/dispute/reversal
- A request is not a completed refund.
- Apply only verified provider events and the approved refund/dispute policy.
- Reconcile financial ledger and entitlement state idempotently.
- Explain access impact without exposing internal fraud signals or provider payloads.

### Creator removes a video
- Remove the item from catalogue visibility promptly.
- Deny new metadata, thumbnail, playback, Range/segment and download requests immediately.
- Revoke active sessions and stop new gateway delivery within the documented bounded response policy.
- Show a neutral “This video is no longer available” state if the member returns through a stale link.
- Do not reveal private moderation reports or legal investigation details.
- Physical deletion of origin and derivatives may complete asynchronously.
- Do not imply that bytes already downloaded or delivered can be recalled.

### Creator or account restriction
A creator account suspension, viewer block, account deletion, or legal/safety restriction can make the library unavailable. Deny access server-side and show only a safe reason appropriate to the viewer.

## 11. Member support and privacy

Support should provide a safe case/reference ID and the minimum relevant membership context. Never ask members to submit passwords, payment credentials or private media URLs. Do not expose Telegram identifiers or internal provider payloads.

Membership lists and payment history are private to the member. Creators receive only the minimum operational entitlement information needed to provide access. Do not reveal unrelated memberships, detailed watch history, member payment credentials or private viewing behavior to creators or other members.

## 12. Error, loading and recovery requirements

Every screen must support:
- Initial loading/skeleton.
- Empty catalogue.
- Pending membership verification.
- Expired/no-entitlement state.
- Protected metadata unavailable.
- Playback startup failure.
- Temporary buffering/network failure.
- Session expiry/re-authentication.
- Removed/restricted video.
- Download unavailable/failed/cancelled.
- Retry without duplicate payment or duplicate download.
- Back navigation and state restoration.

A failure in playback must not blank the entire app or discard unrelated account navigation. Fail closed for protected media, but provide a useful recovery path.

## 13. Security and infrastructure requirements

- Use the selected private media origin and protected Hot-noodles gateway architecture; the current target separates Supabase private Storage for View Once from Telegram private origin/archive for the persistent creator library.
- All creator-library metadata, thumbnails, playback and downloads are authorized server-side.
- Use viewer/item-bound short-lived sessions; no public/reusable media URL.
- Recheck authorization on every new Range/segment/download request.
- Do not expose Telegram credentials, channel IDs, file IDs or origin URLs.
- Avoid sensitive media URLs, bearer tokens and provider secrets in logs, analytics, crash reports, referrers or shared caches.
- Ensure private caches are scoped correctly and protected data is not served to another user.
- Revoke/abort active requests where supported and document the maximum bounded response window.
- The media delivery protocol, Android Chrome behavior, Range support, caching, concurrency, startup performance and cost remain unproven until the separately authorized PoC.
- The browser cannot guarantee prevention of screenshots, screen recording, devtools extraction or external-camera capture.

## 14. Acceptance criteria

- A visitor can discover a creator's published offer without seeing private catalogue data.
- Following does not grant library access.
- Payment activates access only after trusted server verification.
- Membership for Creator A grants no access to Creator B.
- An eligible member sees only published, permitted catalogue items.
- Catalogue loads metadata/thumbnails without fetching full video bytes.
- Selecting one video triggers a fresh server authorization and protected playback session.
- Every Range/segment request is authorized; no reusable public media URL is exposed.
- Playback handles buffering, reconnect, seeking and revocation without leaking media origin details.
- Download is available only when creator permission and current entitlement both allow it.
- Returning to the library preserves navigation state but rechecks entitlement.
- Expiry, refund, dispute, creator removal and account restriction block future access according to the authoritative server state.
- A removed video is no longer discoverable or playable; stale links show a safe unavailable state.
- The UI never claims to erase bytes already delivered or guarantee capture prevention.
- Member memberships and payment history remain private.
- Ordinary feeds remain photo-only; no groups, shared rooms or chatrooms are introduced.

## 15. Decisions and proof-of-concept gates still open

### Product/business decisions
1. Final profile entry label and library discovery default.
2. Whether the member catalogue needs categories, playlists or creator-defined collections at initial launch.
3. Whether playback progress is stored, and what privacy/retention rules apply.
4. Whether captions are creator-uploaded only or generated through a future processing service.
5. Whether downloads are available in the initial release or remain disabled until a later phase.
6. Final membership provider, currencies, price, billing type, cancellation, refund and dispute policies.
7. Whether early fixed-duration renewal extends from paid-through date or begins immediately.
8. Whether a creator can offer multiple tiers later; initial recommendation remains one offer per creator.
9. Support and retention policies for membership/payment history.

### Technical proof-of-concept gates
1. Android Chrome playback on representative mobile devices/networks.
2. Authenticated Range behavior and correct partial-content responses.
3. Server authorization on every Range/segment request.
4. Cache headers and cross-user cache isolation.
5. Seeking, reconnect and abort behavior.
6. Concurrent playback sessions and request limits.
7. Revocation during active playback and bounded response behavior.
8. File formats, codec profile, maximum duration/size and measured startup.
9. Download gateway behavior and revocation if downloads are approved.
10. Storage/egress/worker cost at expected usage.
11. Origin deletion, derivative cleanup and retention behavior.

No PoC, test, provider integration, database migration, code change, deployment, production access-control change or PR merge is authorized by this document. The owner must explicitly approve the isolated PoC and any subsequent implementation.
