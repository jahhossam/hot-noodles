# Hot-noodles — Creator Workspace and Operations Dashboard

**Status:** Proposed product/UX contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library and membership  
**Related documents:**
- `docs/creator-library-experience.md`
- `docs/creator-library-upload-and-publishing-pipeline.md`
- `docs/creator-membership-offer-ux.md`
- `docs/member-creator-membership-journey.md`
- `docs/creator-monetization-earnings-and-payouts.md`
- `docs/creator-library-audience-access-rules.md`

This document brings the creator's library operations, membership offer, audience access, content performance and financial reporting into one coherent workspace. It is a navigation and workflow specification, not an implementation. It does not create an Admin Panel, select payment terms, activate billing or payouts, or change production data.

## 1. Workspace purpose and boundaries

The Creator Workspace is a private management destination for an individual creator to:
- Understand the state of their private video library.
- Upload, organize, publish, edit and remove videos.
- Control per-video download permission and library discovery.
- Configure and review a membership offer when that capability is approved.
- Understand membership activity and access issues.
- Review their own earnings and payout status when those systems exist.
- Resolve content and account actions that require creator attention.

It is not:
- A second social feed or public profile.
- A group, shared room, multi-account space or chatroom.
- The platform Admin Panel.
- A substitute for the payment provider's settlement authority.
- A place to issue official verification badges or administer boost credits/tokens; those remain deferred to the future Admin Panel/business-systems phase.

The ordinary Home, Following, Discover and Saved feeds remain photo-only. Private library videos are accessible only through the separate creator library.

## 2. Entry points and information architecture

Provide one clear **Creator Studio** entry from the signed-in user's own profile/account menu. If the creator has not published a private library, the entry may be labelled **Set up your creator library**. The visitor-facing profile entry remains **Download my private videos** (or an approved shorter label); do not expose Creator Studio to visitors.

Recommended workspace navigation:

1. **Overview** — operational summary and tasks needing attention.
2. **Videos** — upload, catalogue, organize and manage published/processing items.
3. **Membership** — offer configuration and member access overview, only when membership is enabled.
4. **Earnings** — creator's financial summaries and transaction history, only when a verified payment/allocation system exists.
5. **Settings** — library discovery, defaults, download policy and creator-facing preferences.

Use a persistent, compact navigation pattern on desktop and a mobile-first top-level selector or bottom/side navigation that does not crowd the video content. Each section needs a stable route/deep link, clear page title, back behavior and state preservation. Do not create nested navigation so deep that a creator loses the route back to their library.

Hide or clearly mark unavailable modules until their backend dependencies are approved and active. Do not display fake metrics, placeholder balances or nonfunctional buttons.

## 3. Overview dashboard

The Overview should answer four questions quickly:

1. Is my library operating normally?
2. What content needs my attention?
3. How is my membership audience doing?
4. What is the state of my earnings, if monetization is active?

### A. Library health

Show only reliable server-derived indicators:
- Published video count.
- Uploads in progress.
- Items processing or awaiting publication.
- Failed items requiring retry/removal.
- Library storage usage only if a real quota and reliable accounting exist.
- Current library discovery/visibility state.

Every count links to the relevant filtered Videos view. Do not calculate authoritative counts from the currently loaded page.

### B. Attention required

A task list may include:
- Upload failed or needs retry.
- Processing failed or publication blocked.
- Video needs creator review before publishing.
- Membership offer incomplete, paused or expired.
- Payment verification issue affecting a specific transaction.
- Payout setup or identity verification required, if payout support exists.
- A moderation/copyright notice requiring creator response.

Show only information the creator is authorized to see. Moderation notices must follow the separate moderation/rights workflow; do not expose reporter identity or confidential investigation details.

Each task should include severity, safe explanation, date and one direct action. Dismissal must not erase unresolved server-side obligations.

### C. Membership snapshot

Only when membership data exists, show:
- Active entitlements count.
- Pending payment verification count.
- Memberships nearing expiry only where the policy and data permit.
- Failed renewal/past-due count.
- Published offer state.

Counts must use authoritative entitlement records, not page-local results. Do not show individual member identities on the overview by default.

### D. Earnings snapshot

Only when financial ledger and allocation rules are active, show:
- Gross sales for a stated period.
- Creator net allocation for that period.
- Pending allocation.
- Available for payout.
- Latest payout status.

Each value must show currency and period/state. Never combine gross sales with creator earnings or pending funds with available funds. If payout is unsupported, do not show a Withdraw button.

## 4. Videos section — operational content management

The Videos section is the source of truth for the creator's own library catalogue.

### Catalogue

Provide:
- Paginated list/grid with thumbnail, title, duration, publication date and status.
- Search by title and filter by lifecycle state.
- Stable creator-defined ordering.
- Clear download permission state.
- A direct route to each video's editor/detail page.

The catalogue must not fetch full video bytes or instantiate hidden playback elements. Load protected thumbnails/metadata only under the creator's own authorization. Keep pagination and filters in the route where practical so returning from an edit preserves context.

### Video detail and actions

For each video, creator may:
- Preview their own published item through the protected playback flow.
- Edit title and description.
- Replace thumbnail.
- Reorder within the library.
- Change per-video download permission.
- Review publication/processing state.
- Remove the item.

Use explicit confirmation for destructive removal. Explain that removal immediately blocks new member access while origin deletion and derivative cleanup complete asynchronously. Do not imply that bytes already downloaded by a member can be recalled.

### Upload and publication

The workspace should expose the already-defined upload pipeline:
- Select one video per upload session.
- Preflight actual constraints returned by the server.
- Add title, optional description and thumbnail.
- Set downloads off by default.
- Upload resumably with progress/retry/cancel.
- Show validating, processing, origin verification and publication states.
- Publish only after server-side validation and successful origin verification.
- Recover the true server state after reload/device closure.

The creator should not be able to bypass validation or manually set an item to Published.

## 5. Library organization and audience controls

The creator can:
- Reorder videos.
- Edit public-facing library description and offer presentation.
- Choose whether the library entry is discoverable on their profile, subject to platform policy.
- Set an account-level default download permission for future uploads, with per-video overrides.
- Review the audience/access summary before publishing.

Changing discovery visibility must not make private video metadata public. A public library entry can reveal the creator's offer and that an exclusive library exists, but protected titles, thumbnails, playback and downloads remain entitlement-gated under the audience/access rules.

Changing the default download setting must not silently rewrite existing per-video overrides. Show the creator whether a change affects future uploads only or explicitly selected existing items.

## 6. Membership section

This section appears only when the membership offer and entitlement system are available.

### Offer management

Creator can:
- Review the currently published offer.
- Draft edits to description and benefits.
- Review price/currency/billing terms that the platform has approved.
- Preview the visitor-facing offer before publishing.
- Pause or retire the offer where permitted.
- See which offer version applies to new purchases and existing members.

Commercial fields such as price, billing interval, commission, tax, refund terms and payout model must be controlled by approved platform rules. Do not expose arbitrary creator-entered payment instructions or unsupported manual payment collection.

### Member access overview

Show aggregate states:
- Active.
- Pending verification.
- Cancel-at-period-end.
- Past due/grace, only if approved.
- Expired.
- Suspended/revoked.

Default to aggregate counts. If a creator needs to resolve a specific entitlement issue, reveal only the minimum member identity/status necessary for support and service delivery. Never expose payment credentials, unrelated memberships or detailed viewing history.

### Membership actions

Creator may see:
- Offer status and effective version.
- Current aggregate access health.
- A safe support route for entitlement discrepancies.
- Content availability impact where videos are removed or restricted.

Creators must not manually mark a member as paid or grant paid entitlement through an unlogged client action. Any approved complimentary access or manual correction requires a separately designed, audited authorization workflow and is not included here.

## 7. Earnings section

Show this module only when verified payment events, allocation ledger and approved commercial terms exist.

It should link to the separate Creator Monetization specification and provide:
- Gross sales and net creator allocation, separately.
- Provider/platform fee breakdown where contractually relevant.
- Pending, reserved, available and paid amounts.
- Transaction history with immutable event references.
- Refund/dispute/reversal events.
- Payout setup/status/history only after a real payout provider is supported.
- Date filters and private exports.

All figures are server-derived, currency-labelled and tied to a clear period. A payout delay must not silently alter membership entitlements. If financial integration is unavailable, show a clear “Earnings not available yet” explanation only if that status is useful; do not fabricate example balances.

## 8. Settings section

Creator-facing settings may include:
- Library discovery visibility.
- Library title/description.
- Default download permission for future uploads.
- Upload guidance and server-returned quota/limits.
- Account-level membership offer status.
- Data export and account controls where available.

Separate creator-controlled settings from platform-controlled policy. The creator cannot change platform commission, provider fee, payout eligibility, moderation policy or official verification status here.

Any setting that changes member access must show its impact before saving and take effect server-side. Show success only after persistence is confirmed; on failure, retain the previous state and provide a retry path.

## 9. Cross-section workflows

### Publish a new video

Overview → Videos → Upload → Preflight → Details/thumbnail/download permission → Upload → Validate/process → Origin verification → Publish → Video appears in catalogue.

The creator sees one continuous status and can safely leave/re-enter the workspace. A video is not member-visible until the server marks it published.

### Update an existing video

Videos → Select item → Edit → Preview changes → Save → Server confirms → Updated catalogue.

Metadata edits should not create duplicate media or unintentionally reset membership entitlements. Access-affecting changes require explicit confirmation.

### Pause or retire membership offer

Membership → Offer settings → Review impact → Confirm → Server records new offer state/version.

Pausing or retiring an offer stops new purchases according to policy; it does not silently revoke existing paid-through entitlements. Existing member access follows the entitlement lifecycle contract.

### Investigate an access issue

Overview attention item → Membership detail/support context → Review safe entitlement state → Escalate through approved support route.

Creator must not see confidential provider payloads or gain unrestricted entitlement override controls.

### Review earnings and payout

Overview earnings snapshot → Earnings → Select period → Transaction detail → Payout status.

The displayed transaction must reconcile to the immutable ledger and the applicable offer terms. Payout initiation remains unavailable until provider, KYC, tax and payout policies are approved and implemented.

## 10. Roles, security and privacy

Initial Creator Workspace role is the authenticated owner of that individual creator account. No multi-user team, staff seat, shared creator workspace or delegated manager role is included.

Server authorization must verify ownership for every mutation and protected read. Hiding navigation is not authorization.

- Creator can manage only their own videos, offer, library settings and financial records.
- Members cannot access Creator Studio.
- A creator cannot inspect another creator's library or earnings.
- Creator cannot change platform-level fees, provider settings, global moderation decisions or admin badges.
- Do not expose Telegram bot tokens, channel IDs, file IDs, private origin URLs, payment credentials or webhook secrets.
- Avoid placing sensitive financial data or protected media URLs in analytics, logs, crash reports or public page metadata.
- Apply rate limits and audit events to access-affecting changes.
- Use safe error messages that do not leak whether a private member/video/payment record exists to an unauthorized party.

## 11. Loading, empty, error and recovery states

Every workspace section must define:
- Initial loading skeleton.
- Empty library state with a clear first-upload action.
- Empty membership state when no offer exists.
- Module unavailable state when backend/payment capability is not yet active.
- Processing and pending states.
- Recoverable network failure with retry.
- Permission denied/reauthentication state.
- Stale data indication when refresh is required.
- Destructive action confirmation and success/failure.
- Pagination end state.

If a section fails to load, do not blank the entire workspace. Keep other independent sections usable and show a scoped error.

## 12. Mobile and accessibility requirements

- Design mobile-first for narrow Android screens and variable network quality.
- Keep primary actions reachable without covering video content or system navigation.
- Avoid dense financial tables on mobile; use expandable transaction rows with full breakdown detail.
- Maintain readable currency amounts without truncation.
- Support keyboard and screen-reader navigation, accessible names, focus management and clear status announcements.
- Respect reduced-motion settings.
- Do not rely on color alone for upload, payment, membership or moderation status.
- Preserve scroll position and filters when returning from detail views.
- Prevent accidental destructive actions on touch screens.

## 13. Acceptance criteria

- Creator has one clear private entry to Creator Studio.
- Visitors cannot access creator management routes or data.
- Workspace navigation separates Overview, Videos, Membership, Earnings and Settings.
- Unavailable backend modules do not show fake data or nonfunctional actions.
- Overview metrics are server-derived and link to the relevant detail view.
- Video upload, processing and publication states match the authoritative server pipeline.
- Catalogue loads metadata/thumbnails without fetching full video bytes.
- Creator access and mutations are restricted to owned library records.
- Download permission is enforced server-side and changes are reflected on new requests.
- Public library discovery never leaks protected video metadata.
- Membership counts and statuses come from the entitlement authority.
- Earnings are shown only from verified ledger events and approved terms.
- Pending, available and paid amounts remain distinct.
- Financial data is private to the creator.
- Offer pause/retirement does not silently revoke existing paid-through access.
- All access-affecting changes have confirmation, auditability and failure recovery.
- No groups, shared creator workspaces, chatrooms or multi-account rooms are introduced.
- Ordinary feeds remain photo-only; private library videos remain outside them.

## 14. Dependencies and decisions still requiring approval

1. Which creator features are available before paid membership launches.
2. Whether Creator Studio is available to every account or only approved creator accounts.
3. Library discovery defaults and profile presentation.
4. Creator upload/storage quotas and limits.
5. Final membership offer and payment-provider decisions.
6. Commercial terms, fees, taxes and creator payout model.
7. Whether creator-side member support tools require limited member identity display.
8. Whether any future delegated creator manager role is needed (not in initial scope).
9. Retention and export rules for financial statements and creator records.
10. Which aggregate analytics are useful and privacy-safe for initial launch.

Do not treat these open decisions as approved defaults. No code, database migration, payment/payout integration, admin capability, tests, deployment, production change or PR merge is authorized by this document.
