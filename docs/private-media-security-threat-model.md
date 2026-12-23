> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Private Media — Security Threat Model

**Status:** Design-stage threat model; not a security audit or production approval  
**Date:** 2026-12-23  
**Scope:** Phase 6 View Once status media and Phase 7 exclusive-member creator video library  
**Related documents:** `media-infrastructure-decision.md`, `view-once-state-machine.md`, `creator-library-telegram-gateway.md`, `phase-7-creator-library-architecture-dependency-audit.md`

This document identifies the security and privacy properties the implementation must preserve. It does not claim the proposed architecture has been tested, does not approve a media proof of concept, and does not authorize production changes.

## 1. Security objectives

1. Only the authenticated, eligible viewer may obtain media bytes or protected metadata.
2. The server, not the browser, is authoritative for identity, ownership, publication state, expiry, one-time completion, membership entitlement and download permission.
3. View Once claims and creator-library membership entitlements remain separate authorization domains.
4. Telegram credentials, channel identifiers, file identifiers and origin URLs never reach a client.
5. Revocation prevents new authorized delivery promptly; the system must be honest about bytes already delivered to a device.
6. Private media and viewing activity must not leak through URLs, caches, logs, analytics, crash reports, thumbnails, search, referrers or shared-device state.
7. Fail closed when identity, entitlement, claim, publication or origin state cannot be verified.
8. Ordinary Home, Following, Discover and Saved feeds remain photo-only. No group, shared-room or chatroom feature is introduced.

## 2. Assets and security boundaries

| Asset | Sensitivity / required protection |
|---|---|
| User identity and session tokens | High; validate server-side, never log bearer tokens |
| Creator ownership and account restrictions | High; derive from trusted database state |
| Membership entitlement records | High; private and server-authoritative; no client-editable flags |
| View Once claim, lease and completion state | High; atomic transitions and viewer binding |
| Video bytes, thumbnails and metadata | High; private delivery and authorization |
| Telegram bot token, channel ID and file IDs | Critical; server-only secret storage |
| Upload staging objects and processing outputs | High; private, scoped, expiring and cleaned up |
| Playback/download grants | Critical; short-lived, narrowly scoped and non-reusable |
| Moderation reports and rights evidence | High; restricted operator access and retention controls |
| Operational logs and telemetry | Must not contain media, secrets, tokens or identifying origin URLs |

**Trust boundaries:**
- Mobile browser/PWA is an untrusted client, even when the user is signed in.
- Supabase Auth verifies identity; application authorization still requires server/database checks.
- Supabase database/RLS is a policy enforcement layer, not a reason to trust client-supplied IDs.
- Control-plane API is trusted to validate requests and issue narrowly scoped internal grants.
- Media workers process untrusted uploaded files in an isolated environment.
- Telegram is an origin/archive only, not an identity or entitlement authority.
- The protected gateway is the only client-facing creator-library byte-delivery path.

## 3. Threat actors and abuse cases

Assume the system may face:
- An ordinary authenticated user attempting to view another creator's private media.
- An expired, refunded, suspended or blocked member replaying an old request.
- A legitimate member using browser developer tools, modified clients or automation to copy media they can view.
- A malicious creator uploading malformed, oversized or harmful files.
- A compromised user account or shared device.
- A scraper enumerating IDs, thumbnails, metadata or download endpoints.
- A compromised application secret, worker, gateway or Telegram bot.
- An insider with excessive access to private media or moderation evidence.
- Network attackers exploiting weak transport, leaked links or permissive caching.

## 4. Principal threats and required controls

### T01 — Broken object-level authorization / IDOR
**Attack:** Change a creator ID, video ID, upload ID, clip ID or download ID in a request to access another person's resource.

**Required controls:**
- Derive the caller's user ID from a verified server-side JWT; never trust a client-supplied viewer/owner ID.
- Check creator ownership and viewer eligibility for every object operation.
- Use opaque IDs as defense-in-depth only; unpredictability is not authorization.
- Enforce RLS on exposed tables and explicit ownership predicates in server-side queries.
- Test cross-account access denial as a mandatory pre-release security test when testing is reopened.

### T02 — Stale or forged membership entitlement
**Attack:** Edit local state, replay an old success response, forge profile metadata or continue after membership expiry/revocation.

**Required controls:**
- Treat the database entitlement record and approved payment evidence as authoritative; the client never activates access.
- Re-check current entitlement on catalogue metadata, thumbnail, playback session, every Range/segment request and each download request.
- Fail closed on uncertain payment, entitlement, refund/dispute or account status.
- Do not rely on cached client flags or user-editable Auth metadata.
- Keep membership entitlement logic separate from View Once claims.

**Financial boundary:** Payment collection, checkout, payment-provider integration, earnings, payouts, wallet balances and credits are deferred to the final business-systems phase. This threat model defines future authorization requirements only; it does not authorize money movement or financial implementation now.

### T03 — View Once replay, race and claim theft
**Attack:** Open the same clip on multiple devices, race two claim requests, reuse a stale claim, or mark a clip complete without a valid playback session.

**Required controls:**
- Enforce one active viewer/clip claim with an atomic database transition and unique constraints.
- Bind claim generation and secret material to the authenticated viewer and exact clip.
- Use lease expiry and fencing generations so stale sessions cannot complete or update a newer claim.
- Do not consume a view on metadata fetch, render, preload, buffer or claim alone.
- Accept progress/completion only for the active claim generation and monotonic sequence.
- Define interruption and resume behavior explicitly; do not silently permit unlimited replays.
- Server completion is authoritative, while acknowledging browser playback telemetry cannot prove human attention.

### T04 — Media URL, token or origin-secret leakage
**Attack:** Obtain a reusable URL or secret from browser history, referrer, logs, analytics, crash reports, source maps or network traces.

**Required controls:**
- No public bucket or reusable signed URL for View Once or protected creator-library delivery.
- No Telegram URL, bot token, channel ID or file ID in client-visible responses.
- Use authenticated delivery or narrowly scoped internal grants bound to viewer, item, session and generation.
- Redact credentials and media identifiers from logs and telemetry.
- Apply restrictive referrer policy and avoid putting secrets in query strings.
- Keep service-role keys and bot credentials in server-side secret storage only.

### T05 — Cache leakage across users or after revocation
**Attack:** A browser, service worker, CDN, proxy or shared device serves protected bytes to a different user or after access ends.

**Required controls:**
- Set and verify private/no-store response behavior at gateway, origin and any proxy/CDN layer.
- Explicitly exclude protected media routes from service-worker caching and offline precache.
- Do not share cache keys across viewers or entitlement states.
- Verify actual CDN behavior rather than assuming response headers alone guarantee purge.
- Abort active fetches and revoke in-memory Blob URLs on close/access loss where the browser supports it.
- Do not promise deletion of bytes already downloaded or copied by a client.

### T06 — Range/segment authorization bypass
**Attack:** Authorize the first request only, then use altered Range headers, parallel requests or segment URLs after entitlement expires.

**Required controls:**
- Authorize every Range request or media segment, including retries and seeks.
- Validate range syntax, bounds and requested object identity.
- Bind requests to a playback session and re-check current policy.
- Apply per-viewer concurrency, request-rate and bandwidth controls.
- Define bounded behavior for an already-open response; new requests must fail after revocation.
- Never trust a client-provided duration, byte count or completion claim.

### T07 — Upload abuse and malicious media
**Attack:** Upload oversized, malformed, polyglot or exploit-bearing files; falsify MIME type/duration; exhaust storage or worker capacity.

**Required controls:**
- Upload only to private staging using short-lived creator-bound sessions.
- Enforce byte limits while receiving data, not only from Content-Length.
- Verify checksums and probe actual container, codecs, duration, dimensions and stream structure server-side.
- Process in isolated workers with least privilege, resource/time limits, patched media tooling and bounded concurrency.
- Apply quotas, rate limits, cancellation, retry limits and automatic staging cleanup.
- Publish only after all validation/processing gates pass.
- Keep staging and processing outputs private; never expose raw staging paths.

### T08 — Telegram origin compromise or enumeration
**Attack:** A client or attacker obtains Telegram identifiers or calls Telegram directly to bypass Hot-noodles authorization.

**Required controls:**
- Only the server-side origin adapter can access Telegram.
- Store bot credentials in secret management and restrict bot/channel permissions.
- Map internal media IDs to Telegram references in server-only storage.
- Never return Telegram identifiers, download URLs or raw provider errors to clients.
- Gateway checks Hot-noodles authorization before retrieving or delivering origin bytes.
- Rotate compromised credentials and support origin re-mapping/recovery without changing client-visible IDs.

### T09 — Download permission bypass and redistribution
**Attack:** A member manually calls a hidden endpoint or constructs a download request when creator downloads are disabled.

**Required controls:**
- Enforce download permission server-side on every download request, independently from playback permission.
- Require both current entitlement and creator's per-video permission.
- Do not rely on hiding the button.
- Clearly disclose that an authorized download can be retained and redistributed; technical controls cannot prevent copying after delivery.

### T10 — Privacy leakage through discovery and UI
**Attack:** Private catalogue titles, thumbnails, membership state, viewer activity or replies appear in search, public profiles, previews, notifications or other users' UI.

**Required controls:**
- Public visitors may see only the approved public creator identity/offer surface; private catalogue metadata and thumbnails remain hidden until authorized.
- No public video previews in the initial library release.
- Keep individual viewing history private; do not expose member watch logs to creators or other viewers.
- View Once replies remain private to sender and owner.
- Respect blocking, removal, reporting and account-deletion rules across metadata and media endpoints.
- Notifications remain deferred; do not use their absence as a reason to expose reply content elsewhere.

### T11 — Abuse of private replies, uploads or media endpoints
**Attack:** Spam, harassment, scraping, denial of service or repeated expensive playback requests.

**Required controls:**
- Apply per-account and per-resource rate limits and bounded concurrency.
- Define block/report behavior and retention before enabling private replies or public creator uploads.
- Use generic error responses that do not disclose whether another user's private resource exists.
- Monitor aggregate abuse signals without recording media bytes or sensitive content in telemetry.
- Provide operator escalation and audited access for urgent safety/rights cases before paid publishing is enabled.

### T12 — Insider or service compromise
**Attack:** Excessive operator, worker or service permissions expose private videos, reports or credentials.

**Required controls:**
- Least-privilege service identities and separate secrets per environment.
- Separate application DB access, Telegram adapter, media worker and gateway responsibilities.
- Restrict and audit privileged media access.
- Encrypt transport and provider storage; define backup encryption and retention.
- Rotate secrets, maintain incident response and revoke compromised grants.
- Never put production secrets in Git, client bundles or test fixtures.

## 5. Residual risks that cannot be designed away

- Once media bytes reach a device, a modified client can save them; browser/PWA code cannot guarantee screenshot or screen-recording prevention.
- An external camera can record a screen.
- Revocation can prevent future requests but cannot erase bytes already delivered.
- A creator-authorized download can be redistributed.
- A valid account can be compromised or deliberately shared.
- Browser playback signals cannot prove a person watched attentively.
- Cache/CDN purge and deletion behavior depends on every provider in the delivery chain and must be measured.

Product copy must describe these limits honestly. Do not market View Once as impossible to capture or the creator library as copy-proof.

## 6. Security gates before implementation

The following are required design/validation gates, not work claimed complete:

1. Finalize the media-specific data model, RLS matrix and service-role boundaries.
2. Review every client-facing API contract for object-level authorization and information disclosure.
3. Prove authenticated Range/segment delivery and cache isolation on Android Chrome.
4. Prove concurrent View Once claim fencing and completion semantics.
5. Prove entitlement revocation and creator removal stop new byte requests.
6. Prove upload validation, worker isolation, quota enforcement and cleanup.
7. Review Telegram secret isolation and origin mapping.
8. Define incident response, secret rotation, moderation access and data retention.
9. Conduct an independent security review before public release.
10. Reopen app/security testing only when the owner explicitly authorizes it.

A dedicated media proof of concept is a separate activity and requires explicit authorization. General app testing remains postponed.

## 7. Explicit exclusions and change control

- No checkout, payment integration, payment collection, creator earnings, payouts, wallet or credits implementation now.
- No Admin Panel or official verification workflow now.
- No production schema migrations, RLS changes, Edge Function deployment, Telegram bot setup, media worker or gateway deployment from this document.
- No media proof of concept or tests are run by creating this threat model.
- No PR merge, production data changes or release without explicit authorization.
- Ordinary feeds remain photo-only; no groups, shared rooms or chatrooms.

## 8. Next safe engineering step

Translate these controls into a **resource-by-resource authorization matrix** covering profiles, creator libraries, catalogue metadata, thumbnails, upload sessions, staged media, playback sessions, Range requests, downloads, View Once clips, claims, replies and moderation evidence. For each resource, specify who may read/create/update/delete it, the trusted authority, RLS/API enforcement point and expected denial behavior. This can be completed as documentation without touching live systems or starting financial work.
