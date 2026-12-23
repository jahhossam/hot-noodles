# Hot-noodles Creator Library — Audience, Preview and Content Access Rules

**Status:** Proposed product/security contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/creator-library-experience.md`
- `docs/creator-membership-entitlement-lifecycle.md`
- `docs/creator-membership-offer-ux.md`
- `docs/creator-library-telegram-gateway.md`

This document defines what visitors, followers, members and creators may discover and access in a creator's persistent private video library. It does not implement access controls, database policies, membership billing, public previews or media delivery.

## 1. Core access principles

1. The creator library is a separate persistent media product, not an ordinary post feed and not View Once.
2. Following a creator, liking or boosting a post, commenting, or viewing a View Once status never grants library access.
3. Membership is scoped to one creator. An entitlement for one creator grants no access to another creator's library.
4. The creator owns the library content and can remove an item. Removal blocks new access immediately; physical origin deletion may complete asynchronously.
5. Every protected metadata, thumbnail, playback and download request is authorized server-side.
6. The browser must never receive Telegram bot credentials, private channel identifiers, Telegram file identifiers or origin download URLs.
7. Public discovery of an offer does not make its videos or thumbnails public.
8. The app cannot prevent copying of bytes legitimately delivered to an authorized viewer. Download permission is a platform access policy, not DRM.
9. No groups, shared rooms, chatrooms or member-to-member content sharing are part of this feature.
10. Ordinary Home, Following, Discover and Saved feeds remain photo-only. Library videos never appear there.

## 2. Audience classes and permissions

| Audience | Library entry | Offer details | Private catalogue metadata | Protected thumbnails | Playback | Download |
|---|---|---|---|---|---|---|
| Creator/owner | Yes | Manage own offer | Yes | Yes | Yes | Owner access |
| Public visitor | Only if creator/profile policy exposes entry | Published offer only | No, except explicitly public teaser metadata | No, except separately approved public preview asset | No | No |
| Follower without membership | Same as visitor | Published offer only | No additional access | No | No | No |
| Pending-payment visitor | Yes if discoverable | Yes | No | No | No | No |
| Active member | Yes | Yes | Yes, subject to account and creator policy | Yes | Yes | Only if creator permits per item |
| Cancel-at-period-end member | Yes until paid-through expiry | Yes | Yes until entitlement ends | Yes until entitlement ends | Yes until entitlement ends | Yes until entitlement ends and permission remains enabled |
| Expired/past-due member | May see rejoin entry | Published offer only | No protected metadata | No | No | No |
| Suspended/disputed/refunded/revoked member | May see generic access-unavailable state | Offer may remain visible if public | No | No | No | No |
| Blocked/restricted viewer | Generic unavailable state | Do not expose protected details | No | No | No | No |

The server determines audience state using current account, block/privacy and entitlement data. Client-provided roles or cached membership flags are never authoritative.

## 3. Library discoverability

The creator can choose one of two library-discovery modes, subject to platform policy:

### A. Discoverable library entry

- A compact **Exclusive videos** or **Private video library** entry may appear on the creator's profile.
- Visitors may see that a library exists and may view a published membership offer.
- Visitors do not receive private video titles, thumbnails, descriptions, durations or item counts unless the creator explicitly publishes a separately approved public teaser.
- The profile entry must not imply that following grants access.

### B. Hidden library entry

- The library entry is not shown to public visitors.
- The creator and currently entitled members can reach the library through authenticated account surfaces.
- No private metadata is exposed through profile APIs, search indexes, Open Graph tags, page source, analytics or cached responses.
- A hidden entry is not an access-control substitute. Every API request still enforces authorization.

Default recommendation: discoverable entry with no private item metadata. This lets creators advertise that exclusive content exists without leaking the content catalogue.

## 4. Offer visibility is separate from content visibility

A published offer can be public while every library item remains private.

Visitor may receive only:
- Creator's public identity/profile fields.
- Offer name, description and artwork intentionally marked public.
- Approved price, currency, billing interval and terms from the published offer version.
- A generic statement that membership unlocks the creator's private library.

Visitor must not receive:
- Private video titles or descriptions.
- Private thumbnails or poster frames.
- Internal video IDs that can be used to probe endpoints.
- Exact unpublished video count or processing state.
- Telegram identifiers or media gateway references.
- Member list, watch history or private member activity.

If an offer is paused or retired, its state and next-step messaging must be explicit. Do not show a checkout action when new joins are disabled.

## 5. Public preview policy

### Recommended initial release: no public video previews

For the first implementation, do not provide public playable excerpts or public copies of member videos. This reduces accidental leakage and avoids creating a second media-delivery path before the protected gateway is proven.

Creators may publish public photo posts that promote their library, subject to ordinary photo-post rules. These are separate media objects and do not reveal protected library files.

### Future optional preview capability

If public video previews are later approved, they must be a separate creator-published asset with an explicit audience state, not an excerpt automatically derived or exposed from the protected original.

A future preview design must specify:
- Creator explicitly opts in per video.
- Preview duration and resolution limits.
- Whether the preview is silent or includes audio.
- Whether it is a separate encoded derivative.
- Public delivery/cache policy and takedown behavior.
- Whether previews are indexable or shareable.
- Clear UI distinction between preview and full member video.
- No route from preview URL to the protected original or Telegram origin.
- Separate moderation, copyright and privacy handling.

Do not implement a public preview switch until these questions are approved. A private video thumbnail is not itself a public preview.

## 6. Thumbnail and metadata access

Thumbnails can reveal sensitive content even when video bytes are protected. Treat them as protected media by default.

- Creator and active entitled members can access private thumbnails.
- Public visitors receive no private thumbnail by default.
- If a public teaser image is approved later, it must be a separately published derivative with its own public audience and moderation rules.
- Thumbnail URLs must not be permanent public object URLs for private assets.
- Apply authorization before returning private thumbnail bytes or issuing a short-lived viewer-bound delivery grant.
- Do not embed private thumbnails in public profile HTML, Open Graph metadata, search previews, notification payloads or public caches.
- Avoid exposing private titles/descriptions in unauthenticated API responses.
- Use non-enumerable public identifiers for any item that is intentionally visible outside the library; internal IDs must not grant access.
- On membership expiry, block subsequent private thumbnail requests as well as video playback/download.
- Browser cache behavior must be considered. Use private/no-store response policy for sensitive metadata and thumbnails unless a reviewed, viewer-bound cache strategy is proven safe.

The creator's own management interface may display all owned items, including processing/failed items, after owner authorization.

## 7. Membership entitlement checks

For every request involving protected content, the backend must verify:

1. Authenticated account identity.
2. Creator and video identity relationship.
3. Video publication state and not removed.
4. Current membership entitlement for this exact creator, or owner access.
5. Entitlement valid at server time.
6. Account is not suspended or deleted.
7. Viewer is not blocked or otherwise excluded by applicable privacy/safety policy.
8. Requested operation is permitted: metadata, thumbnail, playback or download.
9. Download is enabled for this exact video when operation is download.
10. Rate/concurrency and gateway session constraints.

Recheck authorization:
- When opening the library catalogue.
- When fetching each protected thumbnail or metadata page.
- When creating a playback session.
- For every new HTTP Range request or renewed media segment request.
- When creating a download session and during bounded long-running delivery revalidation.

Do not rely on a one-time authorization at page load for the entire session.

## 8. Access lifecycle and immediate effects

### Membership expires or is revoked

- Stop returning protected catalogue metadata and thumbnails on subsequent requests.
- Deny new playback and download sessions.
- Deny new Range requests.
- Terminate already-open delivery within the gateway's documented bounded revalidation policy.
- Clear protected client state and return the viewer to an access-unavailable state.
- Do not promise that bytes already delivered to the device can be erased.

### Creator removes a video

- Mark it unavailable server-side immediately.
- Deny new metadata, thumbnail, playback and download requests.
- Invalidate or revoke active gateway sessions where supported.
- Queue origin deletion and derived-thumbnail cleanup.
- Keep only the minimal tombstone/audit record required for consistency, safety and legal obligations.
- Do not show removed items to members after authorization refresh.

### Creator pauses or retires the offer

- Pause new joins; do not silently revoke already-paid entitlements.
- Existing active members retain access through their valid paid-through period unless a separately approved safety/refund action applies.
- Retiring an offer prevents new joins and preserves historic membership records.
- Offer visibility and library access are separate: an active member's entitlement remains authoritative even if the public offer is no longer available.

### Creator account becomes private, suspended or deleted

- Private-profile access rules apply in addition to membership, according to the existing profile privacy policy.
- Safety suspension blocks access as required by policy.
- Account deletion initiates the approved library retention and deletion workflow; do not leave orphaned public media.
- The platform must define whether active member entitlements are refunded, terminated or handled through another disclosed policy before enabling monetization.

## 9. Client caching, sharing and search leakage

- Do not place protected video, private thumbnails or protected metadata in public CDN caches.
- Do not use service-worker/offline caches for protected media.
- Do not put private content in Open Graph tags, public sitemap entries, search indexing, link unfurling or anonymous previews.
- Do not place bearer tokens, signed media URLs, Telegram IDs or gateway secrets in analytics or crash reports.
- Clear in-memory protected metadata and revoke temporary object URLs when the user leaves the library or loses authorization, while recognizing that this cannot erase copies already made.
- Share actions may share the creator's public profile or published offer URL only. They must not generate public links to private videos.
- A copied internal video identifier must not bypass authentication or entitlement checks.
- Error responses for unauthorized, missing and removed private items should avoid confirming sensitive item existence to unauthorized users.

## 10. Download permission is independent

- Creator download permission is per video and defaults off.
- A member may play a video without having download permission.
- The download action appears only after the server confirms current entitlement and creator permission.
- Every download request independently verifies both.
- Turning downloads off blocks new download sessions immediately.
- Active transfers are subject to the gateway's bounded revalidation/termination policy.
- Turning downloads on does not grant access to non-members.
- A viewer's local download preference never overrides creator policy.
- Once bytes have been delivered through an authorized download, the platform cannot prevent copying or redistribution.

## 11. Creator controls

Creator controls should be simple and explicit:
- Library discoverability: discoverable or hidden.
- Offer publication: draft, published, paused or retired.
- Per-video download permission: off/on.
- Video publication and removal state.
- Optional public preview: excluded from initial release; do not show a nonfunctional toggle.

Explain consequences before destructive or access-affecting changes. Changing library discoverability does not change existing memberships. Pausing an offer does not cancel current members. Removing a video blocks access to that item for everyone except any strictly authorized internal moderation/retention workflow.

## 12. Required UX states

Design clear states for:
- Discoverable library with published offer.
- Hidden library.
- Public offer with no public video metadata.
- No published offer.
- Offer paused or retired.
- Visitor/follower without membership.
- Payment pending.
- Active member.
- Cancellation scheduled but paid access remains.
- Expired, past-due, refunded, disputed, suspended or revoked member.
- Creator disabled downloads.
- Creator removed a video.
- Creator account private, restricted, suspended or deleted.
- Private thumbnail request denied.
- Protected media gateway unavailable.
- Entitlement changes while viewer is browsing or playing.

For every denied state, explain the next useful action without leaking private content details.

## 13. Acceptance criteria

- Public profile can advertise an available membership offer without exposing private catalogue metadata.
- Default public visitor receives no private video title, description, thumbnail, duration or protected media URL.
- Hidden-library mode does not leak library existence or metadata through unauthenticated endpoints or previews.
- Active entitlement is checked for the exact creator on every protected request.
- Following alone never unlocks anything.
- Expired/revoked membership loses subsequent metadata, thumbnail, playback and download access.
- Creator removal blocks new access immediately while origin deletion runs asynchronously.
- Pausing/retiring an offer does not silently revoke valid paid periods.
- Download permission is checked independently and server-side.
- No public preview is available in the initial scope.
- Any future preview is a separate derivative with a separately approved audience and delivery policy.
- Protected media and metadata do not enter public caches, offline storage, search indexes or share previews.
- Telegram origin identifiers and credentials never reach the client.
- Library videos never enter ordinary photo feeds.
- No groups, shared rooms or chatrooms are introduced.

## 14. Decisions still requiring owner approval

1. Whether library entry is discoverable or hidden by default (recommend discoverable entry, private content).
2. Whether creators may later publish separate public video previews (recommend no previews initially).
3. Whether public offer artwork may be a creator-uploaded image or must use existing public profile media.
4. Exact behavior for active members if creator account is deleted or permanently suspended.
5. Retention duration for removed media, backups and audit tombstones.
6. Whether creators can change download permission for existing videos at any time (recommend yes, with immediate effect for new requests).
7. Whether any video metadata is public by explicit per-item opt-in (recommend none initially).

Do not silently turn recommendations into implementation decisions. No migrations, code, tests, payment activation, deployment or PR merge are authorized by this document.
