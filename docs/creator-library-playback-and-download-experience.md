> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Creator Library — Playback and Download Experience

**Status:** Proposed product and engineering contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/creator-library-experience.md`
- `docs/creator-library-upload-and-publishing-pipeline.md`
- `docs/creator-library-telegram-gateway.md`
- `docs/creator-library-audience-access-rules.md`
- `docs/creator-membership-entitlement-lifecycle.md`

This document defines the member playback and download experience for persistent exclusive creator-library videos. It does not implement a player, gateway, streaming protocol, download service or production access control.

## 1. Product boundaries

- Creator-library playback is a dedicated member-only experience.
- It is not part of Home, Following, Discover or Saved feeds; those remain photo-only.
- It is not View Once. Library videos are persistent while published and while the viewer has valid entitlement.
- A membership entitlement is checked for the exact creator and item.
- Following, viewing a public photo, or watching a View Once clip never grants library access.
- Telegram remains a private origin/archive behind the Hot-noodles backend gateway.
- Clients never receive Telegram credentials, file IDs, channel IDs or origin URLs.
- The initial release has no public video previews.

## 2. Playback entry and screen layout

A member opens a creator profile, enters the exclusive library and selects a published video. The player opens in a dedicated responsive playback screen.

The screen should provide:
- Back navigation to the creator library, preserving the previous catalogue position.
- Creator identity and library context.
- Video title and optional description.
- A responsive player with stable aspect ratio and no unintended cropping.
- Clear loading, buffering, paused, ended and unavailable states.
- Playback timeline and current/total time where supported.
- Play/pause control.
- Mute/unmute and volume control where the device/browser supports it.
- Full-screen control where supported.
- Playback speed choices only if they work consistently with the selected playback format.
- Captions/subtitles when a valid caption track is available.
- A download action only when both creator permission and current membership entitlement allow it.
- An accessible control layout, keyboard support where applicable and screen-reader labels.

Do not add social feed actions or public comments to the player. Any future private creator/member communication remains a separate feature and must not be confused with public comments.

## 3. Playback startup

Recommended request sequence:
1. Client requests a playback session for the selected item.
2. Server authenticates the viewer and checks creator-specific membership entitlement.
3. Server checks item publication/removal state and account restrictions.
4. Server creates a short-lived, revocable playback session bound to the viewer, item and session generation.
5. Client requests media through the protected Hot-noodles gateway.
6. Gateway authorizes the session and requested byte range/segment before delivering data.
7. Player begins playback when sufficient data is buffered.
8. Session is renewed or revalidated according to bounded policy while playback continues.

The session is an authorization handle, not a public shareable URL. It must not contain Telegram credentials or expose Telegram file references. Do not put bearer secrets in query strings, analytics, crash reports or referrer headers.

A page refresh or new device requires a fresh authorization check. Do not rely on a previously cached client-side membership flag.

## 4. Streaming and seeking

The selected delivery protocol must be proven in an isolated media PoC before implementation. The gateway should support efficient progressive/range delivery or an approved segmented streaming format, depending on Android Chrome playback results and the chosen media worker profile.

Requirements:
- Support HTTP Range requests when using progressive media.
- Return correct partial-content semantics and content headers.
- Authorize every new Range request or media segment request.
- Do not allow a previously authorized range to authorize arbitrary later ranges after entitlement revocation.
- Bound request duration and revalidate long-running responses.
- Avoid loading the entire library video before the viewer presses play.
- Fetch only the selected video and small necessary metadata.
- Avoid preloading every video in the catalogue.
- Cancel obsolete requests when the member leaves or selects another video.
- Preserve current playback position during a transient network interruption when authorization remains valid.
- Do not resume automatically after access has been revoked.
- Prevent unbounded concurrent range requests from one client/session.

Seeking should be responsive without bypassing authorization. A seek operation may request a new byte range or segment; the gateway must recheck access. If the selected media format cannot support reliable seeking through the gateway, do not ship a degraded or insecure workaround.

## 5. Buffering and mobile-network behavior

The player should distinguish:
- Initial startup.
- Active playback.
- Temporary buffering.
- Reconnection.
- Network unavailable.
- Session expired.
- Access revoked.
- Media unavailable or removed.

Recommended behavior:
- Show a clear buffering indicator without resetting playback position unnecessarily.
- Retry transient network failures with bounded backoff.
- Avoid retry storms and repeated full-file downloads.
- Resume from the last safe playback position after network recovery, subject to fresh server authorization.
- Pause when the player is hidden or the app is backgrounded, unless the platform later explicitly supports background playback.
- Do not autoplay the next library video by default in the initial release.
- Respect device data-saving and reduced-motion preferences where applicable.
- Do not claim playback is offline-capable.

Adaptive bitrate streaming may be considered only if profiling demonstrates a meaningful benefit and the selected gateway can authorize each segment safely. Do not build a complex rendition ladder before measuring real mobile-network performance.

## 6. Playback sessions and revocation

A playback session should be bound to:
- Authenticated viewer.
- Creator and library item.
- Session ID and generation/fencing token.
- Server-issued expiry/lease.
- Current item publication and restriction state.

Server authorization must be checked:
- At session creation.
- At each new Range/segment request.
- When renewing a session.
- Before starting a new download.
- During bounded long-running transfers.

Access may be revoked because:
- Membership expires or is revoked.
- Payment is refunded or disputed under the entitlement policy.
- Creator removes the video.
- Creator disables downloads.
- Creator account or viewer account is suspended or deleted.
- Viewer is blocked or otherwise excluded.
- Moderation or legal review places a restriction on the item.

When revocation is detected:
1. Deny new media requests immediately.
2. Revoke the session and prevent renewal.
3. Abort active gateway delivery where supported, or stop at the documented maximum response/lease boundary.
4. Pause playback and clear protected player state.
5. Revoke temporary object URLs and cancel outstanding fetches where applicable.
6. Display a concise access-unavailable reason without disclosing sensitive moderation or reporter details.
7. Return the member to the library or offer page when appropriate.

Bytes already delivered to the device cannot be recalled. Do not claim that session revocation deletes previously received data or prevents screen recording.

## 7. Download policy and UX

Downloads are optional and controlled per video by the creator. The default is disabled.

A download is available only when:
- Viewer is authenticated.
- Viewer has a current active entitlement for that creator.
- Item is published and not restricted or removed.
- Creator has enabled downloads for that exact item.
- Account and safety policies permit the operation.

The download button is absent or disabled with a clear explanation when downloads are not permitted. Do not imply that membership automatically includes downloads.

When enabled:
1. Client requests a download session.
2. Server rechecks entitlement and per-item download permission.
3. Server creates a narrowly scoped short-lived download authorization.
4. Gateway delivers the file with correct attachment and filename headers.
5. Gateway revalidates long-running delivery within a bounded policy.
6. Session expires and cannot be reused for unrelated items or viewers.

Additional requirements:
- Never expose a permanent Telegram URL.
- Do not create public signed URLs for private files.
- Do not cache private downloads in public CDN or service-worker caches.
- Apply rate/concurrency limits to reduce abuse and accidental repeated downloads.
- Record minimal operational download events without logging media URLs or secrets.
- A download already completed cannot be remotely erased or technically prevented from being copied or redistributed.

The initial release should not offer offline in-app playback or a persistent offline library.

## 8. Captions, accessibility and device behavior

- Provide captions when creator-supplied or reliably generated tracks are available.
- Clearly identify caption language.
- Do not claim automatic captions exist when none are available.
- Support accessible player labels, focus order and keyboard interaction.
- Ensure controls have adequate touch target sizes on mobile.
- Provide text alternatives for playback errors.
- Respect system reduced-motion preference for nonessential player transitions.
- Do not rely on color alone to communicate buffering, access or error states.
- Test Android Chrome behavior for orientation changes, browser back, app backgrounding and screen wake behavior during the isolated PoC.
- Native-only features must not be represented as guaranteed in the web/PWA experience.

## 9. Privacy and client data handling

- Do not place private media in public caches, service-worker caches or offline storage.
- Use restrictive cache headers for protected responses, subject to measured browser/player requirements.
- Do not expose Telegram origin metadata or long-lived reusable media URLs.
- Keep access tokens and session secrets out of logs, telemetry, URL referrers and error messages.
- Do not send private video titles, playback history or media bytes to unrelated analytics.
- Clear in-memory metadata and temporary object URLs when the viewer exits or access is revoked, while acknowledging this cannot erase copies.
- Avoid third-party player scripts or analytics that receive private media URLs unless separately reviewed.
- Use privacy-preserving aggregate operational metrics for startup latency, buffering, failures and delivery cost.

## 10. Playback history and progress

Playback progress may be used to improve the member experience, but it is not an access entitlement.

Recommended initial behavior:
- Store a viewer's last playback position per item only if the product owner approves this data collection.
- Keep progress private to that viewer and creator-specific library context.
- Do not expose member watch history to other members.
- Do not expose detailed watch history to creators in the initial release.
- Do not use playback progress to imply proof that a viewer watched or understood the content.
- Allow the viewer to resume or restart.
- Clear or expire progress according to the account deletion and privacy retention policy.

The initial implementation may omit server-side progress persistence until privacy and data-retention choices are approved.

## 11. Error and empty states

Provide distinct user-facing states for:
- Membership required.
- Payment verification pending.
- Membership expired.
- Creator has disabled downloads.
- Video removed by creator.
- Video temporarily unavailable.
- Video restricted during review.
- Playback session expired.
- Network unavailable.
- Unsupported media/device.
- Gateway temporarily unavailable.
- Account restricted.
- Creator library no longer available.

Do not reveal whether a hidden or inaccessible item exists to an unauthorized visitor. For moderation restrictions, provide only the approved notice and appeal route.

## 12. Initial release recommendation

Keep playback deliberately simple:
- Dedicated responsive player page.
- Explicit play action; no autoplay on entry.
- One approved mobile playback rendition.
- Progressive/range playback only if Android Chrome and gateway PoC prove it.
- No public preview.
- No offline playback.
- No background playback promise.
- No automatic next-video playback.
- Captions supported when present.
- Download button only when creator explicitly enables it.
- Fresh authorization for playback and every new range/segment request.
- Immediate denial of new requests after entitlement or item revocation.

## 13. Acceptance criteria

- Unauthorized visitors cannot create a playback session.
- Active members can play only items belonging to creators for whom they have valid entitlement.
- Every new range/segment request is authorized.
- Seeking does not bypass entitlement or item-removal checks.
- Expired/revoked sessions cannot be renewed.
- Creator removal blocks subsequent playback requests.
- Download is available only when creator permission and entitlement both pass.
- Download permission changes block new download sessions immediately.
- Telegram identifiers and credentials never reach the client.
- Private media is not stored in public caches or service-worker offline storage.
- Player has clear loading, buffering, interruption, revocation and error states.
- Ordinary photo feeds remain free of library video.
- No public previews, offline mode or unsupported native security claims are introduced.

## 14. Decisions and proof-of-concept gates

1. Progressive MP4 with authenticated Range versus segmented streaming.
2. Exact playback profile, codec, bitrate and maximum source duration/size.
3. Session lease and maximum active response duration.
4. Whether progress/resume state is persisted server-side.
5. Whether captions are creator-uploaded only or may be generated later.
6. Whether download is allowed in all launch markets and what user disclosures apply.
7. Whether download events are visible to creators (recommend aggregate counts only, not member-level history).
8. Gateway hosting and expected bandwidth cost.
9. Android Chrome tests for startup, seeking, backgrounding, reconnection and Range authorization.
10. Cache behavior, abort behavior, revocation latency and concurrent session behavior.

Do not silently convert recommendations into production behavior. No code, database migration, gateway implementation, worker deployment, tests, payment activation, production change or PR merge is authorized by this document.
