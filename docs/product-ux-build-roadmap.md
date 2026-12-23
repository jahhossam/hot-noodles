# Hot-noodles Product UX and Feature Build Roadmap

**Status:** Active planning document  
**Baseline inspected:** production `main` at `72411fa096460024f81a91ac689573ff64cbd93b`  
**Product scope:** mobile-first, picture-only social community built around individual accounts and individual posts.

This roadmap is an implementation inventory, not a claim that every existing feature is production-ready. "Exists" means a corresponding screen, query, mutation, table, or backend function was found. It does not mean the full user experience has been validated. Testing remains deliberately postponed until the owner explicitly reopens it.

- [Private Media Logical Data Model](private-media-logical-data-model.md) — includes the current Supabase-aligned production data model and job-orchestration appendix.

## Product principles and hard boundaries

- Build a credible, polished social product with interaction quality and feature depth inspired by leading social platforms, while retaining a distinct Hot-noodles identity.
- Prioritize complete UX, navigation, interactions, product rules, and backend capability before the final visual/theme overhaul.
- Keep the product focused on individual profiles and individual posts; support multi-photo photo posts and a separate ephemeral View Once status feature.
- Do not add groups, shared/multi-account rooms, group spaces, or chatrooms.
- The main feed remains photo-only. Photo posts may contain up to seven images. Video is permitted only inside the separate View Once status feature; video posts must never enter the ordinary feed.
- Official verification/badge administration and the boost-token economy are deferred together until the future Admin Panel and business-systems phase; they are not prerequisites for the current View Once architecture work.
- View Once is a 12-hour status feature, not a video-feed format. Each status cube can contain up to six short clips, each no longer than 10 seconds and each expiring 12 hours after its own publication. Each viewer can watch each clip only once. Its delivery, one-time access, expiry, replies, boosts and capture limitations require a security design before implementation.
- Do not activate staged migrations, deploy staged Edge Functions, merge draft PRs, or change production data without explicit authorization.
- Do not begin testing until explicitly reopened.

### Existing visual foundation

The repository already contains a documented React UI rebuild (`react/UI_REBUILD_V2.md`) covering design tokens, the application shell, feed cards, profiles/discovery, supporting surfaces, responsive behavior, accessibility, and navigation. That work gives us a usable visual foundation; it does not override the owner's assessment that the current UI is only workable and still needs a later comprehensive design pass. We will preserve useful components and behavior, improve UX now, and reserve the final curated theme overhaul for Phase 8.

## 1. Current production inventory

### 1.1 Application surfaces found

| Surface | Current implementation | Assessment |
|---|---|---|
| Authentication | Email/password sign-in and sign-out | Exists; expand account experience later |
| Password recovery | Dedicated recovery screen | Exists |
| Home feed | Published posts, chronological ordering, infinite paging | Exists; recommendation logic absent |
| Following feed | Posts from followed accounts, chronological ordering | Exists; scaling/personalisation improvements needed |
| Saved | Bookmarked posts | Exists |
| Discover | People list and search for people/caption matches | Exists; weak as a discovery destination |
| Member profile | Identity, bio, follow action, stats and paginated photo gallery | Exists; basic |
| Own profile editing | Avatar, display name, username and bio | Exists; basic |
| Photo composer | Image upload, caption, public/locked access and boost target | Exists; currently one image per post |\n| View Once status | Not present | New feature; planned separately from the photo feed |
| Post management | Caption edit, locked-post target edit and delete | Exists |
| Photo viewer | Full-screen image viewing and download | Exists; download policy needs public/locked enforcement |
| Comments | Read, add and owner-delete comments | Exists; current query returns the earliest 100 and does not page older/newer history |
| Likes | Like/unlike | Exists |
| Boosts | Explicit Boost button and one-unit RPC action | Exists; interaction model needs redesign |
| Bookmarks | Save/unsave | Exists |
| Follow system | Follow/unfollow | Exists |
| Notifications | In-app notification panel, read/unread state and realtime refresh | UI/backend exist; enhancement deferred |
| Main navigation | Home, Following, Saved, Discover, Create; profile/settings overlays | Exists; UX consistency audit needed |
| Account deletion | UI and backend work staged in PR #4 | Not active in production |

### 1.2 Current navigation model

Production routes are hash-based React Router routes. The main sections are:
- `/feed`
- `/following`
- `/saved`
- `/discover`
- `/profile/:id`

The application also has overlays for:
- Create a moment
- Edit profile
- Post management
- Full-screen photo viewing
- Notifications

There is no dedicated settings route or structured settings centre yet. Navigation and overlays need a complete journey audit for entry points, back behavior, history, close behavior, and state preservation.

### 1.3 Current profile capability

The live `profiles` table currently contains:
- ID
- Username
- Display name
- Bio
- Avatar URL
- Created and updated timestamps

The current profile editor supports avatar, display name, username and bio. Public member profiles display moment count, follower count, following count and lifetime boosts received.

Not found in the current production profile model:
- Cover/banner image
- Profile background/cover presentation and highlighted bio items
- Verification status or verification application
- Official or custom badges
- Profile theme/accent customization
- Profile privacy controls beyond existing content/room visibility rules
- Profile links or richer creator identity fields
- Dedicated profile tabs/collections
- Profile sharing workflow

### 1.4 Current feed and discovery behavior

- Home feed reads published posts ordered by publication time and ID.
- Following feed reads posts belonging to followed accounts, ordered chronologically.
- Saved feed follows bookmark creation order.
- Discover loads people by recency when no search is entered. Caption-matched posts are queried when a search term is present.
- No recommendation/ranking engine was found in the current `post_feed` view or client query.
- No user-controlled recommendation preferences for interests, age range, gender preference, or coarse location were found.
- No evidence of a personalised "For You" ranking model, topic/interest graph, content diversity controls, seen-post suppression, or recommendation feedback loop.

Feed algorithm work must be designed as a product capability rather than merely changing a sort order. Ranking should consider relevance, recency, relationship, quality/engagement signals, content diversity, and freshness while avoiding a feedback loop that only rewards already-popular accounts.

### 1.5 Current boost capability

Live database structures include:
- `boost_contributions` with contributor, post, units, source, provider references, idempotency key, status and timestamps.
- `posts.boost_total` and `posts.boost_threshold`.
- `post_unlocks`.
- `private.account_boost_totals` and `profile_boost_totals`.

The current `boost_post` flow inserts a confirmed `in_app` contribution of one unit per unique idempotency key. The current UI exposes a separate Boost button and waits for the RPC before updating the visible post totals.

Not found in the current user-facing product:
- Wallet/token balance
- Token purchase or issuance interface
- Spendable balance and reservation rules
- User transaction history
- Token refunds/reversals UI
- Creator payout/earnings management
- Economy configuration/admin interface
- Tap-anywhere-to-boost media interaction
- Tap-position heart animations
- High-frequency tap queue/batching with per-tap accounting
- Immediate optimistic boost feedback with authoritative reconciliation

**Important design requirement:** animation and feedback must be immediate, while the database remains authoritative. Every accepted intentional tap must map to exactly one accounted boost unit (or a clearly defined batched equivalent), with idempotency, retry handling, and no double charging. The product must define whether boosts are free, token-funded, or support multiple contribution sources before implementing a wallet.

### 1.6 Other current limitations and opportunities

- Comments currently fetch the first 100 in ascending chronological order, not the latest 100; there is no pagination and the visible count is derived from the loaded rows, so counts can be wrong when a post has more than 100 comments.
- The current comment experience is not a full conversation system: threaded replies, comment likes, sticker payloads, rich emoji input, and comprehensive moderation/management are not present.
- Discover needs richer discovery destinations and ranking, not only a search field and people list.
- No report, block, mute, or user-facing moderation workflow was identified in the inspected React surfaces.
- No official verification workflow, badge administration, or creator/administrator console was identified.
- No dedicated appearance settings or theme preference persistence was identified.
- No full account settings centre was identified.
- Notification enhancements remain deferred by explicit product decision.
- Media upload, signed media access, and finalization Edge Functions are active. Their current production configuration and auth checks must be reviewed during the security/release phase; do not change live settings as part of this inventory.

## 2. Backend inventory

The live project contains individual-account social data structures including:
- `profiles`
- `rooms` (one personal room per owner)
- `posts`
- `media_objects`
- `follows`
- `likes`
- `comments`
- `bookmarks`
- `boost_contributions`
- `post_unlocks`
- `notifications`
- `storage_connections`
- Private boost totals

The live project has the media functions `media-url`, `media-upload-url`, and `media-finalize`. The coordinated media cleanup and account deletion work is staged in draft PR #4 and must not be treated as deployed.

The current backend has a boost contribution ledger and aggregate totals, but the inventory did not find a complete wallet/token balance and transaction system. This distinction matters: a contribution ledger is not yet a token economy.

### Draft work not yet in production

Draft PR #4 contains a substantial set of community-data performance, media upload/recovery, media cleanup, and account-deletion changes. It is not merged. Its code and SQL must be reviewed and deliberately activated in the correct sequence before being considered part of the production baseline. The product roadmap does not silently absorb or activate that infrastructure work.

## 3. Implementation roadmap

### Phase 0 — Product UX inventory and interaction map
- [x] Inspect production React route and component inventory.
- [x] Inspect current profile fields and profile editor.
- [x] Inspect current feed query behavior.
- [x] Inspect boost UI and live boost RPC behavior.
- [x] Inspect live tables and Edge Function inventory.
- [ ] Map every user journey and every visible action, including error/empty/loading/pending states.
- [ ] Identify dead ends, duplicated navigation, unclear labels and inconsistent interaction behavior.
- [ ] Build a screen-by-screen UX acceptance checklist.

### Phase 1 — Navigation and core UX completeness
- Audit header, desktop sidebar, mobile navigation and profile entry/return paths.
- Standardize back, close, browser history and route restoration.
- Ensure every action has a clear result, pending state, failure state and recovery path.
- Improve discoverability of profile, settings, create, saved and post actions.
- Review all touch targets, media gestures, menus, dialogs and forms.
- Preserve mobile-first behavior and accessibility.
- Do not begin final brand/theme overhaul here.

### Phase 2 — Feed experience, conversations and recommendation logic

#### 2A. Complete post conversations
- Correct comment retrieval and exact counts, with cursor pagination.
- Add threaded replies with clear parent/child relationships and bounded nesting.
- Add comment likes/reactions with unique per-user records and authoritative counts.
- Support text, Unicode emoji, and a curated/stored sticker catalogue; do not accept arbitrary executable or remote sticker markup.
- Add edit/delete-own-comment rules, post-owner moderation controls, report flows, rate limits and abuse handling.
- Preserve chronological context and provide clear reply navigation.
- Keep comment and reaction writes idempotent and resilient to rapid interaction.

#### 2B. Multi-photo post format
- Extend a post to support one to seven ordered images while preserving every existing single-image post.
- Store media as child records associated with a post, with stable ordering and per-item metadata; do not overload one image URL field.
- Composer must support selecting, previewing, reordering and removing up to seven images before publishing.
- Feed cards and the full-screen viewer must render a swipeable horizontal slideshow with smooth, accessible transitions and position indicators.
- Define upload failure, partial retry, deletion, locked/public access, thumbnail generation and media cleanup behavior for every image in a post.
- Keep existing single-image records readable during a staged migration and backward-compatible rollout.
- Permit post downloads only when the post is public/unlocked; locked posts must not expose a download control or reusable downloadable media URL, and server-side media authorization must enforce the rule.
- Apply platform-appropriate best-effort capture protections to locked media, while clearly documenting that browser/PWA software cannot guarantee screenshot or screen-recording prevention.

#### 2C. Feed recommendations and personalisation
- Define distinct Home/For You, Following, Saved and Discover purposes.
- Design recommendation signals, freshness, relationship relevance and content diversity.
- Use explicit user-provided interests and profile context as relevance signals; bio matching should be semantic/relevance-based and must not expose private profile data.
- Allow optional, user-controlled discovery preferences for gender matching, age range and coarse location only where lawful and appropriate. Do not infer sensitive traits, silently derive exact location, or make gender/age hard eligibility rules.
- Apply the gender preference only when the user has explicitly selected it and eligible alternatives exist; otherwise fall back to other relevant content.
- Treat location as approximate/coarse and optional; never expose a user's precise location through recommendations.
- Provide controls to review, change or disable personalisation signals.
- Add seen-post suppression and duplicate prevention.
- Add ranking safeguards against spam, manipulation and popularity-only feedback loops.
- Improve discover landing content, people recommendations and post exploration.
- Improve feed refresh, pagination, search and state continuity.
- Keep server-side ranking scalable; avoid downloading a user's entire social graph to the client.

### Phase 3 — Boost interaction and accounting foundation (wallet deferred)
- Specify boost semantics, eligibility, unit value and unlock rules using the existing server-authoritative contribution ledger; do not introduce a credits wallet or purchase flow in this phase.
- Design tap-anywhere interaction on eligible media.
- Add immediate tap-position heart/particle feedback.
- Ensure rapid repeated taps are accepted and accounted for individually.
- Design client-side optimistic feedback plus a reliable server-side queue/batch/idempotency protocol.
- Reconcile authoritative boost totals and unlock state. Any spendable credit balance, purchase, reservation, refund or payout remains deferred to the Admin Panel/business-systems phase.
- Prevent self-boosting, replay, duplicate requests, race conditions and overspending.
- Preserve accessibility and provide a non-gesture alternative.
- Do not ship an unbounded request-per-tap implementation.

### Phase 4 — Complete member profiles and creator presentation
- Add an optional profile banner/background image with safe dimensions, crop/position controls and fallback behavior.
- Redesign member profiles as an immersive full-screen profile destination on mobile, while retaining responsive desktop behavior and predictable navigation.
- Add up to three owner-selected bio highlights, with clear display order and privacy/visibility rules.
- Add owner-managed **gallery collections** so a profile owner can group published photo posts into named collections, reorder them, and choose collection cover thumbnails. Visitors can browse a collection without changing the ordinary photo-only feed. Define collection limits, empty states, post membership rules, private-account access, and behavior when a post is deleted or becomes locked. Collections organize existing posts; they do not create groups, shared rooms or multi-account spaces.
- Add an optional **social/app link icon row** to member profiles. Support recognizable icons for services such as TikTok, WhatsApp, Telegram and Instagram, with a scalable allow-listed catalogue for additional supported services. Each item is a compact, icon-only, accessible tap target: no visible app name, username, URL text or descriptive label in the profile row. The icon opens the owner's validated linked destination using the appropriate app/deep link with a safe web fallback. Provide an accessible name for assistive technology and a clear edit/reorder/remove experience for the profile owner. Validate destinations by service, prevent unsafe schemes/open redirects, and define whether each link is public or hidden on private profiles. Do not scrape or imply account verification.
- Expand profile identity and presentation.
- Add richer profile statistics and clear gallery organization.
- Add profile sharing and privacy controls.
- Add creator-focused profile capabilities.
- Ensure profile changes update feed cards and cached profile surfaces consistently.

### Phase 5 — Personal settings and appearance preferences
- Create a coherent settings centre.
- Add theme preference (system/light/dark), persisted on the member profile and synchronized across signed-in devices.
- Apply the selected theme across the application shell, feeds, profiles, authentication and modal surfaces; system mode follows the device color-scheme preference.
- Add persistent member accent preferences with a restrained preset palette (Hot red, Violet, Ocean blue, Emerald, Amber), applied to interactive emphasis, active navigation, links, hover states and focus rings.
- Keep the Hot-noodles logo mark and primary brand identity red regardless of the member's accent selection; maintain contrast in both light and dark modes.
- Add account-level accessibility preferences, persisted on the member profile: motion (system/reduced/full), text size (standard/large/largest) and contrast (standard/high).
- Reduced motion must respect the operating-system preference in System mode and reduce nonessential transitions/animations when explicitly enabled.
- Text-size preferences must scale typography across the interface without clipping key controls or breaking mobile layouts.
- High-contrast mode must strengthen text, borders and keyboard focus indicators in both light and dark themes.
- Add feed, media, privacy and account preferences.
- Account privacy includes a public/private profile mode, approval-based follow requests, request cancellation, and owner accept/decline controls.
- Enforce private-account audience rules in database RLS, feed views, relationship queries and signed-media authorization; never rely on frontend-only hiding.
- Keep basic profile identity discoverable while protecting published moments, gallery data, follower/following lists and profile aggregates for private accounts.
- Keep visual theme implementation behind a reusable token system.
- Defer the final detailed visual redesign until the product UX is complete.

### Deferred future phase — Admin panel and business systems
These items are intentionally postponed until the dedicated administrator console and related business systems are designed together. Do not build isolated placeholders beforehand.

- Official verification applications, evidence review, approval, rejection, appeals, administrator badge issuance/revocation and audit history.
- Credits/boost-token economy: wallet balances, issuance, purchases, spending, reversals, immutable transaction ledger, creator allocation/earnings, payment reconciliation, limits and fraud controls.
- Central administrator permissions, operational audit trails and system-wide controls required by these workflows.

### Phase 6 — View Once status architecture and feature

- [x] Document initial interaction, expiry, one-view claim/completion and privacy requirements in `docs/view-once-architecture.md`.
- [x] Specify the server-authoritative claim, progress, completion, interruption, lease and multi-device state machine in `docs/view-once-state-machine.md`.
- [x] Research media-delivery constraints: reject Telegram hosted Bot API as the direct playback path; document Supabase private Storage as a proof-of-concept candidate, including signed-URL revocation/cache limitations, Free-plan quotas and Edge Function processing constraints.
- [x] Record the owner-approved initial provider decision in `docs/private-media-supabase-storage-architecture.md`: Supabase private Storage for both View Once and the Creator Library, with separate authorization systems and a provider-independent storage adapter. Telegram hosting is removed from the initial architecture.
- [ ] Run a dedicated media proof-of-concept after the architecture is approved; app-wide testing remains postponed.
- [ ] Select and approve the production media origin, playback authorization, cache and deletion model before implementing the feature.
- Keep the ordinary Home/Following/Discover/Saved post feeds strictly photo-only. Do not add video posts, video cards or video autoplay to those feeds.
- Introduce a distinct **View Once** status capability, presented as a vertical stack/rail of small floating cubes along the left edge above the feed. The cube rail is an overlay, not part of the feed layout, and has its own independent vertical scroll and selection/navigation state; scrolling the rail must not scroll the feed and vice versa.
- Each owner's cube uses that owner's profile picture as its persistent cube thumbnail. Use an animated, living glow outline rather than a static border colour. Respect reduced-motion preferences and avoid obscuring feed controls.
- A cube represents one owner's active View Once status collection and can contain up to six clips captured/uploaded at different times. Each clip is at most 10 seconds. Each clip has its own 12-hour expiry clock starting at its publication time; adding a new clip must not reset the expiry of older clips.
- The creator may select a representative video frame/cover for each clip inside the viewer/management experience, while the rail cube itself continues to show the owner's profile picture.
- When a viewer opens a cube, show its available clips in a dedicated immersive full-screen status viewer, with clear progress, owner identity, clip navigation and exit behavior. Do not route these clips into the ordinary photo feed.
- Enforce one successful view per viewer per clip. A clip becomes unavailable to that viewer after they complete watching it. Merely rendering, preloading or buffering must not consume the view. Define interruption, replay, app-close, network-loss, multiple-device and concurrent-claim behavior before implementation.
- When a viewer has watched all currently available clips in a cube, remove that cube from that viewer's active rail with a short pop/shatter-away animation. Expired clips disappear for everyone; a cube remains while it has at least one unexpired clip the viewer has not consumed. The owner can still see their own status-management state until expiry.
- Allow viewers to send private, owner-directed replies to a status. Replies are visible to the status owner and the sender only; they are not shown to other viewers. Treat this as an individual account-to-account interaction, not a public comment thread, group chat or chatroom. Define delivery, notification (notifications remain deferred), retention, deletion, blocking and abuse-reporting rules before implementation.
- Add boost interaction in the status viewer: a double-tap anywhere on the visible status surface starts boost input, and continued intentional tapping/holding gesture input may register repeated boosts until the finger is released. Show immediate tap-position feedback. Preserve an accessible explicit boost alternative and use the same server-authoritative, queued/batched, idempotent accounting rules as Phase 3. Do not introduce a separate client-authoritative balance or build token wallet controls in this phase. Status boosting remains gated on a settled, approved boost-accounting model.
- Do not provide a download action for View Once clips. Apply best-effort platform capture restrictions, but clearly disclose that browser/PWA clients cannot guarantee screenshot or screen-recording prevention. Native Android secure-window controls may reduce capture in a native wrapper but cannot prevent external cameras or every capture path.
- Store View Once clips in a dedicated private Supabase Storage bucket, separate from the Creator Library bucket. Use opaque application asset IDs and a provider-independent server-side storage adapter. Deliver bytes only through a path that reauthorizes each request/Range; do not expose public or reusable signed media URLs. Keep staging, cache, expiry, cleanup and already-delivered-byte limitations explicit.
- Prevent video bytes, signed URLs and playback tokens from entering analytics, logs, crash reports or shared caches. Define moderation/reporting and abuse handling without assuming permanent video retention.
- Set strict upload, duration, file-size, codec, resolution and bitrate limits after device/network profiling. Compress/transcode for mobile delivery, lazy-load only the selected/near-to-play clip, avoid preloading the entire six-clip collection, pause playback when hidden and expire media promptly. View-once is a retention/replay rule, not a first-play bandwidth optimisation.
- Build only after a dedicated threat model, media-delivery/storage decision, privacy review, interaction specification and rollout plan are approved.

#- [x] Approve Supabase private Storage as the initial provider for both private-media products and remove Telegram hosting from the initial architecture. See [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This is documentation-only; no paid resource, bucket, gateway, worker, test or production change is authorized.

- [x] Prepare deterministic synthetic private-media fixtures and expected authorization scenarios in [Private Media — Deterministic Fixtures and Authorization Scenarios](private-media-deterministic-fixtures-and-authorization-scenarios.md), with machine-readable inputs in `fixtures/private-media-fixtures.json`. These are specifications only; no tests were run and no production data was used.

- [x] Prepare the isolated private-media PoC execution procedure and measurable Android playback, Range, authorization, revocation, security and cost acceptance criteria in [Private Media PoC — Execution Procedure](private-media-poc-execution-procedure.md). This is preparation only; execution requires separate owner authorization and a safe isolated environment.
- [x] Assess zero-cost isolation options for the private-media PoC; no dedicated isolated Hot-noodles project is currently verified. See [Private Media PoC — Zero-Cost Environment Assessment](private-media-poc-zero-cost-environment-assessment.md). No project, branch or test infrastructure was created.

## Phase 7 — Private creator video library ("Download my private videos")

**Owner decision recorded (2026-12-23):** The initial creator-library launch is approved for **Uganda only**. Keep the architecture extensible for later country expansion, but do not include other markets in the initial launch scope. UGX is approved as the intended initial currency. This is a future product rule only; checkout, payments, creator earnings, payouts, wallets and credits remain deferred until the final business-systems phase.

- [x] Define the proposed creator-membership and entitlement lifecycle in `docs/creator-membership-entitlement-lifecycle.md`, including payment verification, renewal, cancellation, grace, refund, dispute, expiry-during-playback and creator download permissions. This is a proposed contract only; payment provider, plan terms and commercial policies remain undecided and no membership system is implemented.
- [x] Earlier Telegram-specific gateway design is superseded by `docs/private-media-supabase-storage-architecture.md`; creator upload/playback specifications now follow the Supabase private-storage direction. Protected gateway and worker requirements remain subject to proof-of-concept.
- [x] Specify the creator dashboard, resumable upload journey, processing states, video management, member catalogue, protected playback UX, creator-controlled downloads and membership-dependent access states in `docs/creator-library-experience.md`. This is a product/UX contract only; no membership, payment, upload or playback implementation is active.
- [x] Specify creator membership offer setup/versioning, visitor offer disclosure, checkout states, member subscription management, cancellation/expiry, and the separation of creator revenue/payout accounting in `docs/creator-membership-offer-ux.md`. This is a UX/business contract only; no provider, price, billing interval, fee, payout model or payment integration is selected or active.
- [x] Define library discoverability, public offer versus private content, protected thumbnail/metadata rules, audience permissions, membership expiry/revocation, creator removal, and the initial no-public-video-preview policy in `docs/creator-library-audience-access-rules.md`. This is a proposed access contract only; no public preview or production access-control implementation is active.
- [x] Specify private-library reporting, risk-based moderation, creator notices and appeals, copyright/rights complaint intake, jurisdiction-aware counter-notice handling, media takedown/deletion, evidence access and retention requirements in `docs/creator-library-moderation-and-rights-workflow.md`. This is a policy/workflow proposal only; no moderation tooling, legal notice intake or enforcement automation is active.
- [x] Define the creator upload lifecycle, resumable private staging, server-side validation, dedicated media processing, Supabase private-object promotion/verification, publication gates, cancellation/replacement, quota accounting and cleanup recovery in `docs/creator-library-upload-and-publishing-pipeline.md`. This is an engineering contract only; no upload API, worker or production storage change is active.
- [x] Specify the member playback screen, startup/session authorization, seeking and Range/segment checks, buffering/reconnection, revocation behavior, captions/accessibility, private progress handling and per-video download authorization in `docs/creator-library-playback-and-download-experience.md`. This is a product/engineering contract only; no player, gateway, download service or production access-control implementation is active.
- [x] Define the member journey for discovering creator offers, reviewing terms, provider-verified checkout, private My Memberships management, multiple independent creator memberships, renewal, cancellation, expiry, refunds/disputes and privacy boundaries in `docs/member-creator-membership-journey.md`. This is a member UX/business contract only; no payment provider, price, currency, billing policy or payment integration is selected or active.
- [x] Define creator-facing gross sales, platform/provider fees, net allocations, pending/available/reserved earnings, immutable transaction history, refunds/disputes, payout lifecycle, reporting privacy and financial acceptance criteria in `docs/creator-monetization-earnings-and-payouts.md`. This is a financial product contract only; no provider, commission, payout rail, tax treatment, wallet or money movement is selected or active.
- [x] Unify creator library operations, video management, upload/publication status, discovery/download controls, membership oversight, earnings, settings, security and cross-section workflows into `docs/creator-workspace-and-operations-dashboard.md`. This is a creator UX/navigation contract only; no Creator Studio code, membership/payment/payout integration or admin capability is active.
- [x] Consolidate the member's full journey from library discovery and offer checkout through entitled catalogue browsing, protected playback, optional downloads, return visits, cancellation/expiry, refunds/disputes, creator removal and access revocation in `docs/creator-library-end-to-end-member-experience.md`. This is a unified UX/access contract; the media PoC, payments, player, gateway and production enforcement remain unimplemented and require separate approval.
- [x] Audit Phase 7's live Supabase baseline, staged PR dependencies, target services, logical data domains, API contracts, background workers, security boundaries, implementation order and blocking owner decisions in `docs/phase-7-creator-library-architecture-dependency-audit.md`. This is an architecture/dependency plan only; no code, migrations, services or production changes are active.
- [x] Convert unresolved commercial, payment, media, hosting, download, publication, privacy and operations choices into explicit owner decisions with recommendations, dependencies and an approval record in `docs/phase-7-owner-decision-register.md`. Recommendations are not approvals; production implementation remains gated.
- [x] Document the threat model for private View Once and creator-library media, including authorization bypass, entitlement replay, claim races, secret leakage, caching, Range requests, upload abuse, storage isolation, privacy leakage and residual capture risks in `docs/private-media-security-threat-model.md`. This is a design control catalogue, not a security audit or implementation approval.
- [x] Translate the private-media threat model into a resource-by-resource authorization matrix covering ownership, catalogue metadata, thumbnails, uploads, staging, playback/Range, downloads, View Once claims/replies and moderation evidence in `docs/private-media-authorization-matrix.md`. This is a proposed authorization contract only; no RLS or API policies have been implemented.
- [x] Convert the authorization contract into a provider-neutral logical data model covering View Once claims, creator-library catalogue/assets, uploads/jobs, playback/download enforcement and future creator-specific entitlement boundaries in `docs/private-media-logical-data-model.md`. This is a schema blueprint only; no payment schema, SQL migration or live database change has been created.
- [x] Reconcile the logical private-media model against the live Supabase schema and staged PR #4/#7 migrations, documenting reusable identity primitives, media-path boundaries, the redundant profile FK, migration-version collisions and deferred trust badges in `docs/private-media-live-schema-reconciliation.md`. Inspection was read-only; no database changes or tests were run.
- Add a separate **Private videos** area on a creator's profile, surfaced as a clearly named section such as **Download my private videos**. This is a persistent, access-controlled media library, not a View Once status and never part of the ordinary photo feed.
- The library landing view displays lightweight thumbnails, title/metadata only where appropriate, and pagination. Do not download full video files or create playable media elements until a viewer deliberately opens a video. Fetch/authorize the selected video on demand; pause/stop delivery when playback closes or the app backgrounds.
- Let creators upload and manage longer videos, set thumbnails, reorder or remove items, and choose the eligible audience. Access is restricted to the creator and users with a valid exclusive-member entitlement; a follow alone must not grant access. Define membership plans, billing/renewal, cancellation, grace periods, refunds, entitlement expiry and creator/admin controls before enabling paid access. Do not imply a membership/payment system already exists.
- Add a creator-controlled download permission per library/video (and an account default). When downloads are allowed, eligible members can download through a protected, short-lived, server-authorized path. When disabled, hide the download action and deny download requests server-side. The viewer's own device download preference may control whether an allowed download is initiated automatically, but must never override the creator's access policy.
- Store creator-library originals and approved playback derivatives in a dedicated private Supabase Storage bucket, separate from View Once. Telegram hosting, bot/channel origin and Telegram upload/retrieval adapters are excluded from the initial architecture.
- Use a provider-independent server-side storage adapter and a protected media gateway where required. Every playback, Range/segment and download request must re-check current creator-specific entitlement, publication state and per-video download permission. Never expose service-role keys, object paths, provider URLs or reusable signed media URLs to clients.
- Use private staging and a dedicated worker/queue for byte validation, probing, thumbnail/derivative generation, promotion and cleanup. Do not perform long-running video processing inside Supabase Edge Functions. Final transport, gateway host and worker topology remain subject to isolated PoC evidence and explicit approval.
- Define media formats, duration and size limits, adaptive playback/transcoding, thumbnail generation, resumable uploads, playback progress, bandwidth controls, retention, deletion, backups, moderation and creator quota rules.
- Protect media at every layer: private storage, server-side entitlement checks on every playback/download, short-lived viewer-bound delivery grants, no reusable public URLs, no tokens or file identifiers in logs/analytics/crash reports, and rate limits/abuse controls. Explain that once a member is permitted to download a file, the app cannot prevent them from copying or redistributing it.
- Define what happens when membership expires during playback, a creator removes a video, an account is blocked/deleted, or a payment is refunded/disputed. Ensure access revocation and media deletion are consistent.
- Build only after architecture, threat model, entitlement/billing specification, privacy review, storage/delivery proof-of-concept and rollout plan are approved.

### Phase 8 — Final visual and motion design system
- Revisit brand identity, typography, color, spacing, radii, shadows and iconography.
- Curate feed, profile, discovery, composer, viewer and settings surfaces as one coherent product.
- Add polished skeletons, empty states, errors and success states.
- Refine micro-interactions and transitions without sacrificing responsiveness.
- Respect reduced-motion settings.
- Verify visual consistency across small phones, tablets and desktop.

### Phase 9 — Public release readiness
- Reopen testing only when explicitly authorized.
- Run functional, security, privacy, accessibility and performance validation.
- Validate rapid boost accounting under concurrency and network failure.
- Validate feed performance and backend capacity at realistic growth levels.
- Review moderation, abuse prevention, account recovery and operational procedures.
- Activate staged migrations/functions only through an explicitly approved rollout.
- Prepare production release and rollback procedures.

- [Private Media — RLS and Authorization Policy Matrix](private-media-authorization-matrix.md) — proposed per-relation grants, RLS, API and Storage authorization, reconciled against the live Supabase project.

- [Private Media — Migration-by-Migration Security and Release Sequence](private-media-migration-by-migration-sequence.md) — ordered schema, upload, job/outbox, moderation, entitlement, View Once, Storage and function migrations, plus a separate hardening plan for existing photo/social tables.

- [PR #4 / PR #7 — Migration Collision and Dependency Reconciliation](pr4-pr7-migration-reconciliation.md) — read-only live FK check, duplicate version resolution, migration dependency order, deferred trust badges, and shared React-file integration conflicts.

- [PR #4 + PR #7 — Shared React File Integration Map](pr4-pr7-shared-react-integration-map.md) — file-by-file merge responsibilities for the eight overlapping React files and non-overlapping carry-forward sets.

## 4. Prioritization rules

1. Complete missing core journeys before adding peripheral features.
2. Fix interaction semantics before visual decoration.
3. Design data contracts and accounting rules before building wallet screens.
4. Keep high-frequency interactions server-authoritative and idempotent.
5. Prefer reusable capabilities over isolated page-specific hacks.
6. Do not build a client-only algorithm that cannot scale.
7. Keep notifications and final visual polish in their deferred phases.
8. Do not introduce groups, shared rooms or chatrooms. Keep all ordinary feeds photo-only; video is permitted only in the separate 12-hour View Once status feature.

## 5. Definition of done

A feature is not "done" merely because a button or table exists. It must have:
- A clear product purpose and user journey.
- Complete navigation and back/close behavior.
- Correct permissions and server-side rules.
- Loading, empty, pending, success, error and recovery states as applicable.
- Responsive and accessible interaction behavior.
- Correct cache and realtime behavior where relevant.
- Documented dependencies and safe rollout sequence.
- Testing only when the project owner reopens the testing phase.

## 6. Current planning decision

Phase 6 View Once architecture and Phase 7 private creator-library architecture have been documented as separate capabilities. The current infrastructure-planning task is to reconcile staged database changes and their dependencies before any future implementation or release. Official verification/badge administration and the boost-token economy are deferred together until the future Admin Panel and business-systems phase. The main feed remains photo-only; View Once is a separate ephemeral status capability. The private creator video library remains distinct from View Once. Final visual polish and release readiness follow later.

The staged migration dependency and release-order plan is documented in [Staged migration dependency and release order](staged-migration-dependency-and-release-order.md). It is planning only: no migrations are applied, no tests are run, and no PRs are merged by that plan.

The proposed private-media control-plane and gateway request/response contracts are documented in [Private media control-plane and gateway API contracts](private-media-control-plane-and-gateway-api-contracts.md). These are logical interfaces only; they do not select the final gateway host or media transport and do not authorize a proof of concept, implementation or production changes.

The private-media hosting and infrastructure options, published pricing snapshot, provisional deployment topology and Uganda pilot region-selection gates are documented in [Private media hosting and infrastructure options](private-media-hosting-and-infrastructure-options.md). This is a comparison only; no provider, region, paid plan or proof of concept has been selected or provisioned.

The proposed isolated validation plan, Android/mobile performance targets, authorization and Range test matrix, concurrency/revocation checks, cost-measurement method, stop conditions and execution approval boundary are documented in [Private media proof-of-concept specification](private-media-proof-of-concept-specification.md). This is a plan only; the PoC has not been authorized or run.

The dependency-ordered implementation sequence for the private-media foundation, isolated PoC gate, hosting, control plane, separate View Once and creator-library delivery paths, React integration, security hardening and controlled rollout is documented in [Private media infrastructure implementation sequence](private-media-infrastructure-implementation-sequence.md). This remains a planning document: the PoC, implementation, tests, migrations, deployments and production changes are not authorized by it.


The zero-cost preparation plan for the private-media PoC, including what can be prepared without spending, production boundaries, unverified assumptions and the future spending gate, is documented in [Private media zero-cost PoC preparation](private-media-zero-cost-preparation.md). No paid branch or other infrastructure has been created, and no media PoC has been run.

The provider-independent storage adapter, server-side authorization boundaries, protected media gateway, upload/publication flow, worker boundary, and local mock target are specified in [Private Media — Local Foundation Design](private-media-local-foundation-design.md). This remains documentation only; no source code, resources, tests or production changes were created.

## PR #4 / PR #7 combined integration source review

The combined branch underwent source-only review and now has staged corrections for the identified account-deletion lock, Storage cleanup, function ACL, boost-total view and worker-lease issues. Current integration HEAD: `9878d43ead3c176cb08d6cff5038d84871a9d930`. The latest source-only review also revoked inherited table privileges on six new tables and deferred follow-request RPC grants until the deletion-lock helper exists. These corrections have not been built, tested or applied to Supabase; the branch is **not ready to merge or release**. See [PR #4 / PR #7 integration source review](pr4-pr7-integration-source-review.md).
