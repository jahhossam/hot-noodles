# Hot-noodles Creator Library — Creator and Member Experience Specification

**Status:** Proposed product/UX contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/creator-membership-entitlement-lifecycle.md`
- `docs/creator-library-telegram-gateway.md`
- `docs/media-infrastructure-decision.md`

This document defines the creator-facing management experience and exclusive-member viewing experience for the persistent private video library. It is separate from View Once and from the ordinary photo-only feeds.

It does not implement membership billing, payment activation, video upload, streaming, downloads, database changes or UI code. No pricing, membership duration, creator payout or payment provider is selected here.

## 1. Product boundaries

- The profile section is titled **Download my private videos**. A shorter navigation label such as **Private videos** may be used inside the library after entry.
- This is a persistent creator library. Videos remain available until the creator removes them, the account/library is restricted, or an approved retention rule applies.
- It is not a status, story, post or feed item. Library videos never appear in Home, Following, Discover or Saved.
- The library is for individual creators and individual member accounts. No groups, shared rooms, multi-account spaces or chatrooms.
- Only the creator and viewers with a current exclusive-member entitlement may access protected video content. Following the creator is not membership.
- Creator download permission is enforced by the server. Hiding a button is not sufficient.
- The creator can manage their library independently of whether a membership payment system has been launched. Until membership activation exists, do not represent a user as a paid member or grant access based on a follow.

## 2. Profile entry and access states

### Creator's own profile

Show a clear **Download my private videos** entry in the creator's profile management area. It opens the creator library dashboard.

The entry should show:
- Total published videos.
- Number of videos processing or requiring attention.
- A clear upload action.
- A short explanation that this library is separate from public photo posts and View Once statuses.

Do not expose private video titles, thumbnails or metadata to non-entitled visitors through the profile page or page source.

### Visitor's profile

The profile may show a minimal library entry/teaser if the creator has enabled discovery of the library. The creator's privacy setting controls whether the section is visible at all.

On entry, resolve access server-side and show one of these states:

1. **Eligible member:** show the library catalogue and permitted metadata.
2. **Not a member:** show a membership access screen only if a membership offer has been explicitly configured and published. Otherwise show a neutral unavailable message; do not invent a plan or payment CTA.
3. **Membership pending verification:** show pending status and do not grant playback/download until verified.
4. **Expired/cancelled/revoked:** show access ended and the creator's currently configured membership options, if any.
5. **Creator unavailable or library private:** show a generic unavailable state without leaking whether a particular private video exists.
6. **Network/service failure:** show retry and preserve the user's place; fail closed rather than showing cached protected content.

Membership state must come from the server's entitlement authority, not a client-side flag.

## 3. Creator library dashboard

The dashboard has four primary areas:

### A. Library overview

- Published video count and total storage usage if a reliable quota exists.
- Processing, failed and upload-in-progress counts.
- Current library visibility/discovery setting.
- Upload action.
- Search and filter when the library becomes large enough to need them.

Do not display invented storage limits or plan quotas. If a quota has not been configured, omit the meter.

### B. Video list

Each item displays:
- Creator-selected thumbnail.
- Title.
- Duration.
- Publication date.
- Processing/publication status.
- Download permission state.
- Overflow actions: edit details, change download permission, reorder, remove.

List behavior:
- Paginated/incremental loading.
- Thumbnail and metadata only on initial list load.
- Never create hidden playable video elements or fetch full video bytes for list cards.
- Stable ordering controlled by creator; default newest first until reordered.
- Search/filter by title and status.
- Failed uploads show a safe reason category and retry/remove actions.
- Processing items show progress/state without pretending processing is complete.

### C. Upload action and upload flow

1. Creator selects one video from the device.
2. Show a preflight screen with filename, size, detected duration where available, and supported-format guidance.
3. Explain configured file/duration limits before upload. Exact limits must be set after media profiling and must be returned by the server; do not hard-code unapproved limits in the UI.
4. Creator adds title and optional description.
5. Creator chooses or uploads a thumbnail. If no custom thumbnail is selected, use a generated poster after processing.
6. Creator selects the per-video download permission. Default is **downloads off**.
7. Creator reviews audience/access summary and starts upload.
8. Upload is resumable. Show progress, pause/retry state where supported, and a clear cancellation path.
9. After upload, show **Processing** until validation, processing, Telegram-origin verification and publication all succeed.
10. Show success only after the backend confirms the item is published and retrievable.
11. On failure, show a safe actionable error and whether retry is possible. Never reveal Telegram errors, file IDs or origin details.

The client-provided filename, MIME type, size and duration are hints only. The server validates actual media content.

### D. Video detail/editor

Allow the creator to:
- Edit title and description.
- Replace thumbnail.
- Reorder the video in the library.
- Toggle downloads on/off.
- Remove the video.
- View upload/publication status and a non-sensitive processing summary.

Changes that affect access must be persisted server-side and reflected immediately in subsequent requests. Editing metadata must not silently re-upload or change the underlying media object.

## 4. Upload lifecycle and creator feedback

Present a clear state machine:

| State | Creator sees | Member sees |
|---|---|---|
| Selecting | Local preflight | Nothing |
| Uploading | Progress, pause/retry/cancel | Nothing |
| Processing | Processing status | Nothing |
| Publishing/verifying | Finalizing status | Nothing |
| Published | Available in dashboard | Visible only to eligible audience |
| Failed | Safe reason and retry/remove | Nothing |
| Removed | Removed confirmation | Unavailable; no new media requests |

Rules:
- Do not publish a thumbnail or metadata to unauthorized viewers while processing.
- Do not count a failed/abandoned upload as a published video.
- Upload retries must resume safely and must not create duplicate library entries.
- Cancellation stops future upload work and schedules staging cleanup.
- Removing a published video immediately blocks new playback/download authorization before asynchronous origin deletion completes.
- If the device closes during upload, the dashboard must recover the upload's actual server state on return.

## 5. Member library browsing

The eligible member's library page contains:
- Creator identity and profile link.
- A concise membership/access status.
- A paginated grid/list of thumbnails and titles.
- Duration and optional publication date.
- Download availability indicator only when creator permission is enabled.
- A clear empty state if the creator has no published videos.

Do not show:
- Telegram identifiers or origin details.
- Private processing records.
- Hidden titles/thumbnails for videos the viewer cannot access.
- Playable media URLs in the page data before a selected video is opened.
- Fake view counts, ratings or popularity signals.

The member's library list should remain responsive on low-end mobile networks. Fetch thumbnail and metadata first; fetch video bytes only after an explicit open action.

## 6. Member playback experience

On selecting a video:
1. Request a playback session for that internal video ID.
2. Server verifies identity, current creator-specific entitlement, video publication state, creator policy and account restrictions.
3. Only after authorization, initialize the player using the protected Hot-noodles gateway.
4. Show loading and recoverable network states while the first frame is prepared.
5. Provide standard play/pause, seek, volume, fullscreen and playback-position controls supported by the device.
6. Close playback cleanly, stop/abort outstanding delivery where possible, and return to the same library scroll position.

Player behavior:
- No autoplay when entering the library or scrolling through thumbnails.
- Playback begins only after deliberate selection.
- Pause when the player is hidden/backgrounded where browser lifecycle permits.
- Do not preload adjacent full videos.
- Use correct range/seek behavior only after the gateway proof-of-concept verifies it.
- Show a clear unavailable/expired/revoked state if authorization changes.
- Network retries must request a fresh authorization decision; do not fall back to a cached public URL.
- Do not promise uninterrupted playback when membership is revoked or the origin is unavailable.

## 7. Download experience and policy

Creator control:
- Per-video setting **Allow members to download**.
- Default off.
- Creator can change the setting later.
- A change takes effect for new download authorization requests immediately after the server confirms it.

Member experience:
- If disabled, do not show a download action.
- If enabled and the viewer is entitled, show an explicit Download action.
- Before starting, show file size when reliably known and clarify that the file will be saved to the device.
- Show progress, cancellation and retry where supported.
- Downloads use a distinct server-authorized session and gateway path, not the playback session.
- If membership or permission is revoked before delivery starts, deny the request.
- If permission changes during an active transfer, terminate within the documented bounded response/revalidation policy where technically possible.

The app cannot recall a completed download or prevent an authorized member from copying/redistributing bytes already received. The UI must not claim otherwise.

## 8. Membership presentation dependency

The library UX depends on a separate membership and entitlement system. That system is not currently implemented.

Before showing prices or accepting money, the product must approve:
- Membership plans and whether access is recurring or fixed-duration.
- Currency and prices.
- Payment provider and server-side verification mechanism.
- Renewal, cancellation and failed-payment behavior.
- Grace period, if any.
- Refund, dispute and chargeback rules.
- Creator revenue share, payout method and payout schedule.
- Tax/compliance and user-facing terms.
- Whether a creator can publish a library before enabling a paid membership offer.

Until these decisions are approved and the backend exists:
- Do not show fabricated prices or "Subscribe" buttons that cannot complete a verified payment.
- Do not grant access from a client-side payment success screen or screenshot.
- Do not implement a fake membership state for production.
- Use test-only entitlement fixtures only in a separately authorized proof-of-concept.

The detailed state and payment lifecycle belongs in `docs/creator-membership-entitlement-lifecycle.md`.

## 9. Privacy, permissions and safety

- Creator owns and manages their library items.
- Only the creator can upload, edit, reorder or remove their own videos.
- Members can view only when a current entitlement is valid.
- Download permission is checked independently from playback.
- Private-profile and block rules apply in addition to membership.
- A creator can remove a video; new playback/download requests stop immediately.
- Account suspension/deletion and membership revocation are enforced server-side.
- Thumbnails and metadata inherit the video's audience rules.
- Do not expose media origin references, access tokens or reusable bearer URLs in React state, browser logs, analytics, crash reports or shared caches.
- Avoid storing protected video in service-worker/offline caches.
- Do not add public comments or group chat to the library. Any future private creator/member support channel requires its own separately approved scope.

## 10. Accessibility and responsive behavior

- All upload, edit, permission and playback actions have accessible names and keyboard/focus behavior.
- Download permission is a labeled control with explanatory text, not a color-only icon.
- Upload progress exposes a screen-reader-readable status.
- Errors explain recovery actions without exposing infrastructure details.
- Player controls remain usable on narrow screens and with touch, keyboard and assistive technology.
- Respect reduced-motion preferences.
- Preserve scroll position and focus when opening/closing player and editor surfaces.
- Provide clear confirmation for destructive removal; do not require confirmation for reversible metadata edits.

## 11. Empty, loading, error and edge states

Specify and implement:
- Creator has no videos.
- First upload in progress.
- Several uploads processing.
- Upload interrupted by network/app close.
- Upload rejected for unsupported/corrupt/oversized media.
- Processing or origin publication failure.
- Library pagination loading/failure.
- Member has no entitlement.
- Membership payment is pending verification.
- Entitlement expires while browsing or playing.
- Creator disables downloads while member is on the detail screen.
- Creator removes a video while a member is browsing/playing.
- Private profile, blocked relationship or creator account restriction.
- Telegram origin temporarily unavailable.
- Gateway unavailable or range/seek unsupported.
- Member cancels a download or loses connectivity.
- Creator deletes account/library.

All protected states fail closed. A transient failure must not accidentally grant access.

## 12. Acceptance criteria before implementation

- Creator can understand the distinction between public photo posts, View Once statuses and persistent private library videos.
- Creator can upload, resume, cancel, monitor, edit, reorder and remove library videos.
- A video is not visible to members until server-side processing and origin verification complete.
- Non-members cannot retrieve protected thumbnails, metadata or video bytes.
- Following alone never grants library access.
- An entitled member can browse metadata without downloading full videos.
- Video bytes are requested only after explicit selection.
- Playback and seeking work through the protected gateway only after the isolated delivery proof-of-concept passes.
- Creator-disabled downloads are hidden in the UI and denied by the server.
- Creator-enabled downloads still require a current entitlement and separate download authorization.
- Membership/payment states are authoritative and cannot be forged by the client.
- Expiry, revocation, removal, account restriction and network failure have explicit outcomes.
- No Telegram secret, channel ID, message ID, file ID or origin URL reaches the client.
- No library video appears in Home, Following, Discover or Saved.
- No groups, shared rooms or chatrooms are introduced.
- Testing remains postponed until explicitly reopened; the media proof-of-concept also requires separate authorization.

## 13. Decisions still open

- Whether library discovery is public, hidden, or configurable per creator.
- Final membership offer presentation and plan terms.
- Whether creators may offer a free preview, and what preview metadata/media is exposed.
- Upload size/duration/format limits and creator quotas.
- Thumbnail crop/aspect-ratio rules.
- Library maximum item count and ordering controls.
- Whether downloads default off globally (this document recommends off).
- Playback quality selection and adaptive bitrate strategy.
- Active-stream revocation bound.
- Retention, backups and deletion windows.
- Moderation/reporting and creator appeal workflows.

Do not silently decide commercial terms or technical limits. Bring explicit options and evidence for approval.
