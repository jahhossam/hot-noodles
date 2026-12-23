> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

> **Current data-model and orchestration contract — 2026-12-23:** For the Supabase-private-Storage architecture, use the **Production Data Model and Job Orchestration** appendix in [Private Media Logical Data Model](private-media-logical-data-model.md) as the current reference for Creator Library storage objects, upload sessions, processing assets/outputs, durable jobs, transactional outbox, worker leases/fencing, moderation and publication. This document supersedes conflicting Telegram-origin entities and Telegram transfer jobs in older proposals. The older material below is retained as historical context; do not implement superseded Telegram-specific details. No schema, queue, worker, bucket or production change is authorized.

# Hot-noodles Private Media — Control-Plane and Gateway API Contracts

**Status:** Proposed interface contract; documentation only  
**Scope:** View Once status and the private creator video library  
**Related:** `private-media-security-threat-model.md`, `private-media-authorization-matrix.md`, `private-media-logical-data-model.md`, `view-once-state-machine.md`, `creator-library-playback-and-download-experience.md`  
**No production changes:** This document does not create endpoints, tables, RPCs, Storage policies, buckets, workers, Telegram bots or gateways.

## 1. Contract principles

1. Supabase Auth is the user identity provider. Every user-facing control-plane request validates the bearer JWT server-side and derives the actor ID from verified claims.
2. The browser never supplies authoritative owner, viewer, creator, entitlement, publication, download-permission, expiry or completion claims.
3. View Once consumption and creator-library membership are separate authorization domains. A View Once claim never grants creator-library access, and membership never grants a View Once replay.
4. The ordinary Home, Following, Discover and Saved feeds remain photo-only. These APIs do not create video feed posts.
5. The control plane decides whether an action is allowed. The media delivery adapter delivers bytes only after checking a server-issued, narrowly scoped authorization.
6. No public bucket, reusable signed media URL, Telegram URL, Telegram file ID, channel ID, bot token, service-role key or private origin path is returned to the client.
7. All mutating operations are idempotent where retries are expected. State transitions use server time, version checks and fencing generations.
8. Errors reveal no more private resource information than necessary. Authorization failures fail closed.
9. These contracts are provider-neutral. Entitlement is an authoritative server-side predicate; payment collection and financial implementation are explicitly outside this phase.
10. Route names below are proposed logical routes, not deployed or committed application interfaces. The eventual transport may be Supabase Edge Functions, a dedicated API or a combination, subject to hosting and media PoC decisions.

## 2. Common request and response conventions

### Authentication

User-facing requests use:

- `Authorization: Bearer <Supabase access token>`
- `Content-Type: application/json` for JSON bodies.
- TLS only.

The server validates token signature, issuer, audience and expiry. The actor ID is taken from the verified subject. A client-supplied `user_id` is rejected or ignored; it never selects the authorization identity.

### Idempotency and concurrency

For retryable mutations, accept an `Idempotency-Key` header generated uniquely for the logical user action. The server stores the result for the actor, operation and key. Repeating the same key and same request returns the original result; reusing it with a different payload returns a conflict.

State-changing requests also include an expected resource version where appropriate. The server uses row locks or compare-and-swap semantics and increments a version on successful transition. Stale versions receive a conflict response and must refresh state.

### Common response envelope

Successful control-plane responses use a consistent envelope:

```json
{
  "data": {},
  "request_id": "opaque-correlation-id"
}
```

Errors use a stable machine-readable code and safe message:

```json
{
  "error": {
    "code": "ACCESS_UNAVAILABLE",
    "message": "This content is unavailable.",
    "retryable": false
  },
  "request_id": "opaque-correlation-id"
}
```

Do not return SQL errors, storage paths, origin provider details, internal object identifiers, credentials or raw exception messages.

### Error semantics

| HTTP | Meaning | Client behavior |
|---|---|---|
| 400 | Malformed request or invalid range/parameter | Correct request; do not retry unchanged |
| 401 | Missing, invalid or expired authentication | Re-authenticate |
| 403 | Authenticated actor is not permitted | Show generic unavailable/access-denied state |
| 404 | Resource absent or existence must be concealed | Show unavailable state |
| 409 | Idempotency payload mismatch, stale version, already-open claim or conflicting state | Refresh state; do not blindly retry with a new key |
| 410 | Expired or permanently consumed View Once item | Remove from available rail |
| 413 | Upload exceeds a server-enforced limit | Explain limit without exposing internals |
| 416 | Requested byte range is invalid or unsatisfiable | Refresh media metadata/player state |
| 422 | Valid request shape but media/state validation failed | Show safe actionable reason |
| 429 | Rate or concurrency limit reached | Respect bounded `Retry-After` |
| 503 | Temporary origin, worker or delivery dependency unavailable | Bounded retry with backoff |

The API may use a generic 403 or 404 where distinguishing the resource would leak private existence.

## 3. View Once control-plane API

View Once uses Supabase private Storage as the selected storage direction. Whether media bytes are fetched through authenticated Storage RLS or a narrowly scoped Hot-noodles gateway remains a delivery PoC decision. The control-plane contract does not expose a public or reusable URL.

### 3.1 Read the viewer's status rail

**Proposed:** `GET /v1/view-once/rail`

Returns only cubes that the viewer is currently allowed to see and that contain at least one published, unexpired, unconsumed clip for that viewer.

Example:

```json
{
  "data": {
    "items": [
      {
        "owner": {
          "profile_id": "opaque-profile-id",
          "username": "creator",
          "avatar": "authorized-avatar-reference"
        },
        "available_clip_count": 2,
        "latest_published_at": "server-timestamp",
        "rail_version": 18
      }
    ]
  },
  "request_id": "opaque-correlation-id"
}
```

The rail response must not include private media paths, raw clip claim secrets, Telegram references or clips already completed by this viewer. The avatar follows the profile's own visibility rules.

### 3.2 Read a cube's available clip metadata

**Proposed:** `GET /v1/view-once/owners/{owner_id}/clips`

- Verify the viewer is eligible to see this owner's status under the approved profile/privacy/block rules.
- Return only published, unexpired clips not completed by this viewer.
- Return ordered metadata, duration, server-derived expiry and safe cover references.
- Do not mark any clip viewed or claimed merely because metadata was read.
- Do not disclose hidden, expired, deleted or completed clip details.

### 3.3 Create or resume a claim

**Proposed:** `POST /v1/view-once/clips/{clip_id}/claims`

Request:

```json
{
  "client_session_nonce": "random-per-open-session-value",
  "expected_clip_version": 4
}
```

The nonce is a retry/correlation aid, not proof of identity or authority.

Server checks, atomically:

1. Authenticated actor is not the clip owner.
2. Clip is published, unexpired and not deleted/restricted.
3. Viewer remains eligible under profile/privacy/block rules.
4. The viewer has not completed this clip.
5. No other unexpired claim owns the viewer/clip pair.
6. The claim generation and lease rules in the View Once state machine are respected.

Successful response:

```json
{
  "data": {
    "claim_id": "opaque-claim-id",
    "claim_secret": "one-time-secret-returned-once",
    "generation": 7,
    "lease_expires_at": "server-timestamp",
    "resume_position_ms": 0,
    "media_handle": "opaque-clip-bound-handle"
  },
  "request_id": "opaque-correlation-id"
}
```

The claim secret is returned only over TLS, is bound to actor, clip, generation and lease, and must never appear in a URL, log, analytics event or persistent local storage. A same-session retry must not create a second claim or reset progress. A competing device receives a safe `CLAIM_ALREADY_OPEN` conflict response.

The media handle is opaque and is not itself sufficient authorization. It must be paired with the authenticated actor and current claim generation at the delivery layer.

### 3.4 Acknowledge playback progress

**Proposed:** `POST /v1/view-once/clips/{clip_id}/claims/{claim_id}/progress`

Request:

```json
{
  "generation": 7,
  "sequence": 12,
  "position_ms": 4200,
  "client_playing": true
}
```

- Authenticate actor and verify claim secret in a protected header, not the body if avoidable.
- Verify current claim generation, lease, clip state and expiry.
- Accept strictly increasing sequence numbers; duplicate sequence retries return the original acknowledgement.
- Reject backwards or implausible progress according to the state-machine policy.
- Treat client playback signals as hints, not proof of human attention.
- Do not consume the clip on progress acknowledgement.

Response returns the accepted sequence, acknowledged position and current server lease expiry.

### 3.5 Complete a clip

**Proposed:** `POST /v1/view-once/clips/{clip_id}/claims/{claim_id}/complete`

Request:

```json
{
  "generation": 7,
  "final_sequence": 18,
  "final_position_ms": 10000
}
```

The server verifies the active generation, current claim, valid progress sequence and the approved completion rule. The proposed 95% threshold remains unapproved and must not be hard-coded until the owner approves it. Seeking directly to the end must not be treated as proof of playback.

On success, atomically mark the viewer/clip pair completed and make it unavailable to that viewer. Completion is permanent and idempotent. A stale generation cannot complete a newer claim. Merely closing the viewer, buffering, seeking or rendering does not complete a clip.

### 3.6 Release or abandon an incomplete claim

**Proposed:** `DELETE /v1/view-once/clips/{clip_id}/claims/{claim_id}`

Only the current claim owner and generation may release the lease. Release preserves the safe resume checkpoint and does not consume the clip. If the device disappears, lease expiry enables controlled recovery. A stale release cannot clear a newer claim.

### 3.7 Private owner-directed status replies

**Proposed:**
- `GET /v1/view-once/clips/{clip_id}/replies`
- `POST /v1/view-once/clips/{clip_id}/replies`
- `DELETE /v1/view-once/replies/{reply_id}`

The sender must be an eligible viewer under the product rules. Only the sender and status owner may read the reply. No other viewers receive it; it is not a public comment or group conversation. Apply length limits, abuse controls, block rules and report handling. The API must not reveal the sender to other viewers.

### 3.8 Owner clip management

**Proposed:**
- `POST /v1/view-once/clips` — reserve an upload.
- `POST /v1/view-once/clips/{clip_id}/finalize` — ask the server to validate and publish.
- `PATCH /v1/view-once/clips/{clip_id}` — update permitted owner metadata/cover before expiry.
- `DELETE /v1/view-once/clips/{clip_id}` — immediately block new viewer access and queue cleanup.

Enforce a maximum of six active clips per owner cube, maximum ten-second decoded duration per clip, independent 12-hour expiry from each clip's own publication timestamp, and server-assigned publication time. Client-provided duration, MIME type and expiry are not authoritative. Exact upload size/codec constraints remain open pending the media PoC.

## 4. Creator library control-plane API

The creator library is a persistent private catalogue with Telegram as a server-side origin/archive. Telegram is never the client delivery endpoint. Every member-facing operation checks current entitlement for the exact creator and item, independently of View Once claims.

### 4.1 Public creator identity and offer surface

**Proposed:** `GET /v1/creators/{creator_id}/library-offer`

Returns only the approved public-facing creator identity and published offer information. It must not return private catalogue titles, item counts if those reveal private activity, thumbnails, upload state, member lists or Telegram data. Payment/checkout fields are deliberately omitted from this contract until the final business-systems phase.

### 4.2 Read private catalogue

**Proposed:** `GET /v1/creators/{creator_id}/library/videos`

- Authenticate viewer.
- Resolve current entitlement on the server for the exact creator.
- Apply account restriction, block and moderation rules.
- Return published and accessible catalogue metadata only.
- Never rely on a client-side `is_member` flag.
- Never return origin identifiers or media storage paths.
- Cache only metadata with a policy that cannot leak private catalogue data across users; default to private/no-store until a safe cache design is proven.

The creator's own Studio catalogue is a separate owner-authorized read and may include draft/processing states that members cannot see.

### 4.3 Upload session lifecycle

**Proposed:**
- `POST /v1/creator-library/uploads` — reserve one upload session.
- `GET /v1/creator-library/uploads/{upload_id}` — read authoritative upload state.
- `PUT /v1/creator-library/uploads/{upload_id}/parts/{part_number}` — submit a bounded part where supported by the selected staging protocol.
- `POST /v1/creator-library/uploads/{upload_id}/finalize` — close the upload and queue validation.
- `DELETE /v1/creator-library/uploads/{upload_id}` — cancel and queue temporary-object cleanup.

Every operation verifies creator ownership, library ownership, account eligibility, quota reservation, upload-session expiry and fencing generation. The server checks actual bytes and checksums. Client MIME, file name and declared size are hints only. Repeated part uploads and finalization must be idempotent. A stale session cannot finalize after cancellation or replacement.

Exact chunk sizes, direct-upload grants, resumability protocol, source-file limits and worker queue are not fixed here; they depend on hosting and media PoC evidence.

### 4.4 Publication and removal

**Proposed:**
- `GET /v1/creator-library/videos/{video_id}` — owner-only detail for Studio.
- `PATCH /v1/creator-library/videos/{video_id}` — owner metadata/settings updates.
- `POST /v1/creator-library/videos/{video_id}/publish` — publish only after server validation and required review.
- `POST /v1/creator-library/videos/{video_id}/unpublish` — immediately block member reads.
- `DELETE /v1/creator-library/videos/{video_id}` — immediately block new access and enqueue origin/derivative cleanup.

The server owns state transitions. A creator cannot directly set `published`, `validated`, `download_allowed` or moderation status through arbitrary field updates. Removal first denies new access; origin deletion is asynchronous and retried safely.

### 4.5 Playback session creation and closure

**Proposed:**
- `POST /v1/creator-library/videos/{video_id}/playback-sessions`
- `POST /v1/creator-library/playback-sessions/{session_id}/renew`
- `DELETE /v1/creator-library/playback-sessions/{session_id}`

Creation checks current entitlement, published state, account eligibility, block/moderation restrictions and creator ownership rules. It returns an opaque session identifier and a short-lived media handle. Renewal repeats all authorization checks. Closing revokes the session and cancels associated delivery where supported.

Example:

```json
{
  "data": {
    "session_id": "opaque-session-id",
    "generation": 3,
    "expires_at": "server-timestamp",
    "media_handle": "opaque-video-bound-handle",
    "delivery_mode": "gateway"
  },
  "request_id": "opaque-correlation-id"
}
```

The actual delivery mode may be authenticated progressive Range or an approved segmented protocol. This response must not contain a Telegram URL, file ID, channel ID, service credential or reusable public URL.

### 4.6 Download authorization

**Proposed:**
- `POST /v1/creator-library/videos/{video_id}/download-sessions`
- `DELETE /v1/creator-library/download-sessions/{session_id}`

The server requires both current entitlement and creator-enabled per-video download permission. A download session is scoped to one viewer, one video, one generation and a short expiry. Every subsequent byte-range/retry request is reauthorized. Downloads are disabled by default. The API must not promise that an authorized recipient cannot copy or redistribute downloaded bytes.

## 5. Media gateway contract

The gateway is a byte-delivery component, not an entitlement database and not a general-purpose proxy. It accepts only opaque internal handles issued by the control plane and resolves origins server-side.

### 5.1 Request shape

**Proposed:** `GET /v1/media/{opaque_handle}`

Required:
- Authenticated user context or an equivalent narrowly scoped, short-lived grant carried in a protected authorization header.
- For View Once, a valid claim secret/generation bound to the authenticated viewer and exact clip.
- For creator playback/download, a valid session bound to viewer, creator, item, permission and generation.
- Optional standard `Range` header for progressive media.

Do not place authorization secrets in query strings. Do not accept arbitrary origin URLs, bucket names, object paths, Telegram file IDs or channel IDs from the client.

### 5.2 Authorization before delivery

For every request, including each new Range request or segment:

1. Authenticate the viewer/grant and validate expiry.
2. Resolve the opaque handle server-side; reject unknown or cross-resource handles.
3. Verify session/claim generation and fencing state.
4. Re-check the relevant domain authorization:
   - View Once: clip published, not expired/deleted, viewer eligible, claim current and not completed.
   - Creator library: exact creator entitlement current, video published/not removed, viewer/account eligible, moderation state allows access.
   - Download: all playback checks plus current per-video download permission.
5. Validate requested range and enforce byte/concurrency limits.
6. Fetch only the mapped origin object from the configured private provider.
7. Stream bytes with bounded response duration and cancellation behavior.
8. Record a safe authorization/delivery event without media bytes, tokens or origin secrets.

If authorization cannot be checked, the gateway returns no media bytes. A previously authorized request does not authorize arbitrary future ranges.

### 5.3 HTTP behavior

For progressive byte-range delivery, implement correct `206 Partial Content`, `Content-Range`, `Accept-Ranges`, `Content-Length`, `Content-Type` and `416 Range Not Satisfiable` semantics. A full response may use `200 OK` only when permitted by the selected protocol and authorization policy.

Use `Cache-Control: private, no-store` as the safe initial policy, plus appropriate referrer and content-security headers. Do not allow shared CDN caching, service-worker caching or cross-user browser cache reuse. The exact header set must be validated against Android Chrome and the selected player.

The gateway must:
- Bound range length, concurrent requests and response lifetime.
- Reject malformed, overlapping or abusive range patterns according to a documented policy.
- Abort upstream fetches when the client disconnects or the session is revoked, where supported.
- Avoid buffering an entire large video in memory.
- Prevent path traversal, SSRF and arbitrary origin selection.
- Never forward upstream Telegram headers or error bodies to the client.
- Return generic safe errors with a correlation ID.

### 5.4 Origin adapters

The gateway may use separate internal adapters:
- Supabase private Storage adapter for View Once.
- Telegram private-origin adapter for creator-library media.
- Future approved media providers behind explicit interfaces.

Adapters accept internal asset references from trusted database mappings only. Telegram credentials and origin identifiers remain server-only. Telegram is not an authorization authority: Hot-noodles performs all membership, claim and permission checks before each delivery request.

## 6. Background job contracts

Jobs are at-least-once delivery and must be idempotent. Every job includes a stable job ID, resource ID, operation, expected resource version, fencing generation, creation time and trace/correlation ID. Do not include bearer tokens, media bytes or secrets in queue payloads.

| Job family | Trigger | Required safeguards |
|---|---|---|
| View Once media validation | Upload finalized | Verify actual bytes, decoded duration, format and owner; reject over 10 seconds |
| View Once expiry cleanup | Clip expires/deleted | Authorization denies immediately from timestamps/state; cleanup retries do not restore access |
| Creator media validation/processing | Upload finalized | Probe bytes, enforce approved constraints, idempotent derivatives |
| Telegram origin transfer | Derivative ready | Server-only credentials, idempotent upload, verify origin receipt before publication |
| Creator removal cleanup | Item removed | Deny access first; delete origin/derivatives asynchronously; retry with fencing |
| Upload reservation expiry | Session expires/cancels | Release quota once and clean staging safely |
| Moderation/rights restriction | Approved case action | Deny new access immediately and preserve only approved evidence |

Payment, payout, earnings, wallet and credit jobs are intentionally not specified here.

## 7. Audit and observability contract

Record structured events for security-relevant decisions:
- Actor ID (internal), resource type and opaque internal ID.
- Operation and allow/deny outcome.
- Safe reason code.
- Session/claim generation and idempotency key hash where relevant.
- Timestamp, request correlation ID and bounded delivery metrics.

Never log:
- Media bytes or thumbnails.
- Access tokens, claim secrets, internal grants or signed URLs.
- Telegram bot tokens, file IDs, channel IDs or download URLs.
- Full private object paths.
- Private reply bodies in general access logs.
- Raw device fingerprints.

Logs must not become a second private-media catalogue. Retention, access roles and privacy disclosures require separate approval before production use.

## 8. Open decisions and explicit gates

The following remain unresolved and must not be silently selected by implementation:

- Whether View Once media uses authenticated direct Supabase Storage Range requests or a narrow gateway.
- Whether creator playback uses progressive Range or segmented streaming.
- Gateway/worker hosting, queue technology, operating budget and scaling strategy.
- Exact media limits, codecs, chunk sizes, lease durations, range limits and concurrency caps.
- Exact View Once completion threshold and interruption/resume semantics.
- Private-account eligibility rules for status viewing and creator membership.
- Creator self-preview behavior.
- Active response cutoff after entitlement expiry/revocation.
- Cache/CDN behavior proven on supported Android browsers.
- Moderation roles, evidence retention and operational escalation.
- Final entitlement policy remains a future business-systems decision; no payment implementation is included.

### Required gates before implementation

1. Owner approves the outstanding product/security policies.
2. Hosting and cost architecture is selected from evidence.
3. The separately authorized media PoC demonstrates playback, seeking, Range authorization, cache behavior, abort/reconnect, concurrency and expiry on target Android browsers.
4. Physical schema/RLS design is reconciled with the live database.
5. API and gateway threat review is completed.
6. Owner separately authorizes implementation and, later, any production rollout.

## 9. Explicit exclusions

This contract does not authorize:
- Payment, checkout, membership billing, creator earnings, payouts or money movement.
- Wallets, credits or boost-token economy.
- Admin Panel, verification applications, badge issuance or appeals.
- View Once or creator-library implementation code.
- SQL migrations, RLS changes, bucket changes or Edge Function deployment.
- Telegram bot setup, media workers, queues or gateway deployment.
- Media PoC, testing, PR merge or production release.

The main feeds remain photo-only. No groups, shared rooms or chatrooms are introduced. General app testing remains postponed until the owner explicitly reopens it.
