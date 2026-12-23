> **Current architecture:** Supabase private Storage is the approved initial provider for both View Once and the Creator Library. Telegram is excluded from the initial design. This document is a zero-cost, documentation-only preparation artifact. It does not authorize implementation, PoC execution, tests, resource creation, database changes, deployment or spending.

# Hot-noodles Private Media — Local Foundation Design

**Status:** Proposed engineering foundation; documentation only  
**Scope:** Shared private-media infrastructure for View Once and the exclusive-member Creator Library  
**Budget:** USD 0 during preparation  
**Production impact:** None

## 1. Purpose

Prepare a small, provider-independent foundation before provisioning an isolated Supabase project. The foundation defines the boundaries between:

1. **Control plane:** identity, metadata, permissions, state transitions and upload/playback session issuance.
2. **Storage adapter:** private object operations against Supabase Storage initially, with no provider-specific assumptions in product logic.
3. **Media gateway:** authenticated byte delivery, HTTP Range handling, aborts and per-request authorization.
4. **Media worker:** bounded validation, probing, thumbnail/derivative generation, promotion and cleanup.
5. **React client:** requests actions using opaque application IDs; it never receives storage credentials, bucket paths or reusable media URLs.

This is an architecture and interface contract, not source-code implementation. Local mocks may later validate deterministic request/state behavior, but cannot prove hosted Storage performance, Range semantics, revocation or Android playback.

## 2. Product and security boundaries

### Shared infrastructure, separate authorization

View Once and Creator Library may share authentication, storage adapter, gateway runtime, worker runtime, observability conventions and operational tooling. They must not share entitlement rules.

| Capability | View Once | Creator Library |
|---|---|---|
| Access predicate | Valid viewer-specific clip claim, unexpired clip, active account and claim generation | Published item, active entitlement for that exact creator, active account and item restrictions |
| Lifetime | Each clip expires 12 hours after its own publication | Persistent until removal or approved retention action |
| Replay | One completed view per viewer/clip | Repeated playback while entitled |
| Download | Never offered | Only if creator enables it for that item and viewer remains entitled |
| State | Upload, publication, expiry, claim, completion, removal | Upload, validation, processing, publication, entitlement, playback, removal |
| Feed placement | Separate View Once status viewer | Separate creator library/player |
| Ordinary feeds | No video cards or autoplay | No video cards or autoplay |

Following a creator never grants library access. A View Once claim never grants library access. Membership never permits a consumed View Once clip to replay.

### Server authority

- Authenticate every user-facing request using a server-validated Supabase Auth access token.
- Derive the actor from verified token claims; never trust client-supplied owner, viewer, creator or user IDs for authorization.
- Do not use user-editable user metadata as an authorization source.
- The browser receives opaque application asset IDs and session handles only.
- Never return service-role/secret keys, bucket names, object keys, provider URLs, internal origin identifiers or raw storage credentials.
- Fail closed if identity, entitlement, claim state, publication state or provider metadata cannot be verified.
- Keep View Once claim state and Creator Library entitlement checks in distinct policy modules.

Creator entitlement remains deny-by-default until a separately approved final business-systems phase supplies a verified entitlement source. No payment or membership activation is implemented by this design.

## 3. Proposed runtime topology

```text
React / Android Chrome
       |
       | HTTPS + Supabase Auth JWT
       v
Control Plane API  ----------------------> Supabase Postgres
       |                                  (metadata, claims,
       |                                   upload/playback sessions)
       |
       | opaque, short-lived app session
       v
Private Media Gateway
       |
       | server-only provider adapter
       v
Supabase Private Storage
       ^
       |
Media Worker + bounded job queue
(validation, probe, thumbnails,
transcode if approved, promotion,
verification, cleanup)
```

The control plane handles short stateful operations. The gateway handles streaming and Range requests. The worker handles CPU- and memory-intensive media processing. Do not assume Supabase Edge Functions are suitable for long-lived video proxying, transcoding or high-throughput streaming.

The final hosting location and exact runtime are intentionally unresolved until the isolated PoC and cost review. A local mock can implement the same interfaces without Supabase credentials.

## 4. Provider-independent storage adapter

The adapter is server-only. Product services must not import Supabase Storage SDK calls directly.

### Logical interface

The eventual implementation should provide operations equivalent to:

| Operation | Input | Required behavior |
|---|---|---|
| `reserveUpload` | Internal asset ID, bounded upload specification | Create a private, isolated staging target; return an opaque upload session |
| `writePart` | Upload session, part/offset, bytes, checksum | Enforce session ownership, size limits, idempotency and fencing |
| `getUploadState` | Upload session | Return authoritative accepted parts/offsets, not client guesses |
| `finalizeUpload` | Upload session, expected checksum/size | Close writes atomically; verify bytes; enqueue validation once |
| `inspectObject` | Internal object reference | Return trusted size, checksum and provider metadata |
| `readRange` | Internal object reference, validated byte range | Stream only the requested bytes; propagate abort/backpressure |
| `promoteObject` | Staging reference, final internal reference | Copy/move only after validation; verify final object |
| `deleteObject` | Internal object reference | Delete idempotently |
| `verifyDeleted` | Internal object reference | Confirm object absence before marking cleanup complete |

All provider references are server-side records. Public application APIs accept an opaque asset ID, never an arbitrary bucket, path, URL or provider reference.

### Supabase implementation boundary

- Initial provider: Supabase private Storage.
- Plan separate private buckets for View Once and Creator Library; create none during this preparation.
- Do not reuse the existing image-only production `private-media` bucket or public `profile-avatars` bucket.
- Keep staging logically separate from published objects; whether staging uses its own bucket is a later capacity/security decision.
- Use a server-only credential boundary. Never expose the service-role or secret key to React.
- Keep Storage object names random and non-semantic; do not encode usernames, creator names or sensitive metadata in paths.
- Do not use public buckets or reusable signed URLs for playback.
- Verify the current Supabase Storage API, resumable-upload behavior, authenticated Range behavior, quotas and pricing against current documentation before writing an adapter. This document deliberately does not pin an unverified SDK method or claim a capability has been proven.

### Provider replacement

The application database stores an internal asset ID and a server-only provider/object reference. Authorization depends on application state, not on Supabase URLs or storage-specific metadata. A future provider change must require only an adapter and controlled object migration, not a rewrite of View Once or membership rules.

## 5. Authorization service boundary

Use separate policy entry points even if they share common identity and account checks.

### View Once policy

A media request is allowed only when all conditions hold:

1. JWT is valid and actor is an active account.
2. Clip exists, is published, is not removed and has not expired according to server time.
3. The actor has a valid claim for this exact clip.
4. Claim state and generation are valid for the current playback session.
5. The clip has not already been completed by this viewer.
6. Any account block, owner restriction or moderation restriction permits access.

Preload, metadata fetch, buffering, a partial byte response, pause, app backgrounding or network loss must not consume the clip. Completion is an explicit server-accepted state transition. The exact completion threshold and interruption/replay policy remain open decisions; do not invent a client-side completion rule.

Concurrent claim attempts must resolve atomically. A claim lease has a fencing generation. Duplicate completion is idempotent; a stale generation cannot complete or reopen a newer claim.

### Creator Library policy

A media request is allowed only when all conditions hold:

1. JWT is valid and actor is an active account.
2. Item is published, not removed and not blocked by moderation or creator/account restrictions.
3. A current, verified entitlement exists for the exact creator who owns the item.
4. The requested operation is permitted: catalogue view, playback or download.
5. For downloads, the creator's per-video download permission is enabled in addition to the entitlement.
6. Any account block or creator-specific restriction permits access.

A missing, stale, unavailable or unverifiable entitlement is denied. The client cannot set membership status. Financial implementation remains deferred.

## 6. Media gateway contract

The gateway is the only planned client-facing byte-delivery path unless the PoC proves that a direct authenticated Supabase Storage path provides equivalent authorization and revocation guarantees.

### Request shape

- Client requests an application route using an opaque media ID and its authenticated session.
- Optional `Range` header is parsed and validated by the gateway.
- Gateway resolves the internal asset record; it does not accept caller-supplied storage paths.
- Gateway invokes the relevant View Once or Creator Library authorization policy for every new GET/Range request.
- Gateway reads from the provider adapter and streams with bounded buffering and backpressure.
- Client aborts propagate upstream so abandoned playback does not continue consuming bandwidth unnecessarily.

### HTTP behavior to support

| Condition | Expected behavior |
|---|---|
| Full authorized read | `200` with correct content length/type and private cache policy |
| Valid byte range | `206`, correct `Content-Range`, exact byte count |
| Unsatisfiable range | `416` with correct `Content-Range: bytes */length` |
| Malformed range | Safe `400` response |
| Missing/expired auth | `401` |
| Authenticated but not entitled/claimed | Generic `403` or concealed `404`, consistently applied |
| Removed, expired or revoked asset | Deny new request; never return cached bytes as a fresh authorization |
| Provider unavailable | Safe retryable server error; do not leak provider details |

The gateway must support bounded response sizes, timeouts, concurrency caps, request cancellation and correct stream error handling. It must not buffer entire large videos in memory.

### Cache and revocation

- Use private/no-store behavior for sensitive media unless a later measured design approves a stricter viewer-bound cache model.
- Never put media bytes, tokens, signed URLs or playback grants into logs, analytics, crash reports or shared caches.
- Reauthorize every new Range/segment request. A playback session is not a permanent entitlement.
- Revocation blocks new requests. It cannot recall bytes already delivered or guarantee removal of bytes already buffered by an authorized client.
- Do not claim browser/PWA screenshot or screen-recording prevention is guaranteed.

## 7. Upload and publication flow

Creator Library and View Once use different product rules but can share bounded upload primitives.

1. **Reserve:** authenticated owner asks the control plane to create an upload session for a specific product/resource.
2. **Authorize:** server verifies ownership, account status, quotas and product-specific limits.
3. **Stage:** bytes are written to private staging through a narrowly scoped upload capability or gateway-mediated part upload. The exact transport is left open pending PoC and current Supabase documentation.
4. **Resume:** after interruption, client asks the server for authoritative part/offset state. Repeated part writes and finalization are idempotent.
5. **Finalize:** server closes the upload session, verifies expected byte count/checksum and prevents further writes.
6. **Validate:** worker probes actual file bytes, container, streams, duration, dimensions, codec and configured limits. Browser MIME type and client metadata are untrusted hints.
7. **Process:** worker generates only approved thumbnails/derivatives. FFmpeg or other long-running processing does not run inside an Edge Function.
8. **Promote:** worker promotes validated output to the appropriate private final bucket and verifies stored size/checksum.
9. **Publish:** control plane performs product-specific publication checks and changes state atomically.
10. **Cleanup:** abandoned staging objects and failed processing outputs are deleted idempotently with auditable completion.

Do not publish an asset merely because the browser says upload completed. Do not let a stale upload session overwrite a replacement or publish after cancellation.

### View Once-specific limits

- Maximum six active clips per owner.
- Maximum ten seconds per clip.
- Each clip expires independently 12 hours after its own publication.
- A new clip never resets an older clip's expiry.
- No download operation exists for this product.
- Expired media is inaccessible immediately by policy; physical object cleanup may be asynchronous.

### Creator Library-specific limits

- Longer videos use the same validated staging and worker foundation.
- Publication is separate from upload completion.
- Private catalogue metadata and thumbnails remain protected by the same entitlement boundary.
- Download remains disabled by default and requires both current entitlement and creator permission.
- Membership/payment activation is not part of this foundation.

## 8. Worker and queue boundary

The worker consumes server-created jobs only. The browser cannot enqueue arbitrary object paths or processing commands.

Required job properties:
- Unique job ID and idempotency key.
- Asset ID and expected asset version.
- Lease expiry and fencing generation.
- Bounded retry policy and dead-letter state.
- Maximum source bytes, processing time, memory and output size.
- Server-generated operation type and validated internal object references.
- Structured, redacted outcome and correlation ID.

Initial job types may include `validate_source`, `generate_thumbnail`, `create_playback_derivative` (only if approved), `promote_asset`, `delete_staging` and `delete_expired_asset`.

No durable queue or worker is created during this preparation. A local in-memory fake may later model job state, but cannot prove durable retry, concurrency or recovery behavior.

## 9. Local mock foundation

When code implementation is separately authorized, the first local harness should use:
- Synthetic media fixtures only; no production user media.
- A fake storage adapter backed by a local temporary directory or in-memory byte fixtures.
- A deterministic clock so expiry and entitlement scenarios are repeatable.
- Fixed synthetic identities and roles from `private-media-deterministic-fixtures-and-authorization-scenarios.md`.
- A fake entitlement resolver that defaults to deny and can return only explicit fixture states.
- A local gateway that implements full reads and Range responses against fixture bytes.
- An event/audit sink that redacts tokens, bytes and provider paths.
- No Supabase credentials, production URLs, production users or production database connection.

The mock must implement the same interface as the future Supabase adapter. It may validate request parsing, state transitions, idempotency and expected HTTP shapes. It cannot validate hosted Supabase Storage, real Auth/RLS, Android carrier performance, hosted Range behavior, egress or revocation under real infrastructure.

Do not run this harness or app-wide tests now; testing remains postponed. This section defines a future implementation target only.

## 10. Local-to-hosted progression gates

| Gate | Evidence required | Permitted next step |
|---|---|---|
| L0 — Design | This contract reviewed; unresolved policy choices listed | Owner may separately authorize local source implementation |
| L1 — Local mock | Deterministic local behavior and code review; no production credentials | Prepare isolated-host PoC plan |
| L2 — Environment | Fresh zero-cost quote, approved organization/project, disposable data and cleanup plan | Create only explicitly approved isolated resources |
| L3 — Hosted PoC | Explicit PoC authorization and approved test scope | Run only the approved private-media measurements |
| L4 — Architecture | Results, security findings, performance and total cost reviewed | Propose physical schema and deployment topology |
| L5 — Implementation | Separate approval for exact code/schema scope | Implement only approved non-production changes |

No gate is automatically passed by writing this document. A zero-dollar budget means no paid branch, project, gateway, worker, storage plan or other resource may be provisioned.

## 11. Open decisions before code

The following remain unresolved and must be settled before implementation where applicable:

- Exact local runtime and gateway framework.
- Exact hosted gateway/worker provider and region.
- Direct-to-private-Storage upload versus gateway-mediated chunk upload.
- Whether View Once can use direct authenticated Storage Range or requires the gateway.
- Creator Library playback transport and rendition strategy.
- Exact upload size, duration, codec, resolution, bitrate and quota limits.
- View Once completion threshold, interrupted playback and replay semantics.
- Staging bucket layout, lifecycle rules and cleanup guarantees.
- Queue technology, retry policy, worker concurrency and operational ownership.
- Measured cost ceiling and acceptable Uganda mobile-network performance.

Do not infer that any one of these has already been selected.

## 12. Current status and exclusions

- Supabase private Storage is the approved initial provider direction only.
- Telegram is not part of the initial architecture.
- No isolated Supabase project or branch has been created.
- No bucket, table, policy, migration, Edge Function, gateway, worker or queue has been created or changed.
- No source code has been implemented under this document.
- No tests or media PoC have been run.
- Production Supabase remains unchanged.
- No payment, checkout, membership billing, earnings, payout, wallet, credit or boost-token implementation is included.
- No groups, shared rooms or chatrooms are introduced.
- Ordinary feeds remain photo-only; video remains limited to the separate View Once and Creator Library experiences.
- App-wide testing remains postponed until the owner explicitly reopens it.

**Next safe step:** review this interface contract, then decide whether to authorize a local mock implementation as a separate, explicitly scoped code change.