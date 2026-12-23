> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Creator Library — Telegram Upload and Protected Media Gateway Architecture

**Status:** Proposed technical architecture; not implemented or proof-of-concept validated  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/media-infrastructure-decision.md`
- `docs/creator-membership-entitlement-lifecycle.md`

This document defines how creator videos should move from a member's device into a private Telegram origin and how an entitled member can play or download them without receiving Telegram credentials, identifiers or origin URLs.

It does not select a final hosting vendor, create infrastructure, configure a Telegram bot, create database objects, deploy code or activate paid memberships.

## 1. Architecture decision

Use a server-controlled media pipeline with five independent responsibilities:

1. **React client:** creator upload UI and member playback/download UI. It never talks to Telegram directly.
2. **Hot-noodles API/control plane:** authenticates users, verifies creator ownership, membership entitlements, upload quotas and creator download policy; creates upload and playback sessions.
3. **Media processing worker:** validates, probes, scans and optionally transcodes uploaded files. It is a background worker, not a short-lived serverless request handler.
4. **Telegram origin adapter:** the only component allowed to use the Telegram bot token, private channel/chat ID and Telegram file identifiers.
5. **Protected media gateway:** streams or delivers bytes to authenticated, entitled members, supports HTTP Range when proven, and never exposes Telegram origin details.

Supabase remains the identity, application database and entitlement authority. Telegram is private origin/archive storage, not a client-facing CDN and not an authorization system.

### Logical flow

```mermaid
flowchart TD
  A[Creator React app] -->|Authenticated upload session| B[Hot-noodles API]
  B --> C[Private temporary staging]
  C --> D[Media validation and processing worker]
  D --> E[Telegram origin adapter]
  E --> F[Private Telegram channel]
  E --> G[Supabase video metadata]
  H[Member React app] -->|Playback request| B
  B --> I[Membership and video authorization]
  I -->|Short-lived internal grant| J[Protected media gateway]
  J --> E
  E --> F
  F --> E
  E --> J
  J --> H
```

The diagram is conceptual. The gateway may retrieve from a self-hosted Bot API/local file store or from a temporary delivery cache depending on proof-of-concept results. Do not assume Telegram itself supports the exact byte-range behavior required by an HTML video player.

## 2. Upload pipeline

### Step 1 — Creator starts an upload

The React client requests an upload session from the Hot-noodles API.

The API must:

- Authenticate the creator.
- Verify the requested library belongs to that creator.
- Verify the creator account is allowed to upload.
- Enforce plan/account upload quota, maximum file size and concurrent upload limits.
- Create an opaque upload ID and short-lived upload authorization.
- Record expected file metadata supplied by the client as untrusted hints only.
- Return a resumable upload configuration and allowed chunk size.

The creator must never receive a Telegram bot token, channel ID, Telegram file ID or Telegram upload URL.

### Step 2 — Upload to temporary staging

The client uploads to a private staging destination controlled by Hot-noodles. It must not upload video bytes directly to Telegram from the browser.

Requirements:

- Resumable/chunked upload so mobile network interruption does not require restarting a large upload.
- Each chunk bound to the authenticated upload session and creator.
- Verify chunk offsets, total length, content checksum and upload ownership.
- Enforce total upload size server-side, not from a client-provided Content-Length alone.
- Reject unexpected content types and malformed uploads.
- Use a short staging retention TTL; abandoned and failed uploads are deleted automatically.
- Do not put staging objects in a public bucket or issue permanent public URLs.
- Never use Supabase Edge Functions as a large-file upload proxy.

The staging provider is not yet selected. It may be a dedicated object-storage bucket or a disk-backed upload service on the worker host, subject to capacity, security and cost review. Supabase Storage should not automatically become the long-video staging layer because the purpose of the provider split is to avoid routing all creator-library video bytes through the Supabase Free project.

### Step 3 — Validate and process

After upload completion, the API enqueues a processing job and returns a pending status. The worker then:

1. Verifies actual byte size and cryptographic checksum.
2. Probes the actual container, codecs, duration, dimensions, frame rate and audio tracks using a maintained media-probing tool.
3. Rejects malformed files, unsupported codecs, disallowed duration/resolution/bitrate, corrupt streams and policy violations.
4. Performs malware/content safety checks appropriate to the platform's moderation policy.
5. Generates a thumbnail/poster and lightweight metadata.
6. Transcodes to a defined mobile-friendly playback profile when required.
7. Re-probes the final output and verifies it meets configured limits.
8. Produces a stable internal media ID and upload-processing report.

The accepted video formats, maximum duration, file-size cap, target codecs, resolution ladder and bitrate are still product/operations decisions. Do not invent final limits before measuring expected creator use and hosting costs.

Do not run FFmpeg or long-running processing inside a Supabase Edge Function or a synchronous API request. Use a dedicated worker/managed media processing service with bounded concurrency and retry handling.

### Step 4 — Store to private Telegram origin

After validation, the Telegram adapter sends the approved media to a private channel/chat.

- The bot is a server-side service identity with only the permissions required to post and retrieve library media.
- Prefer a dedicated private channel per platform or a carefully partitioned private origin; do not create one channel per creator without a demonstrated operational need.
- Every uploaded object is associated with an internal media ID, creator ID, content checksum, Telegram origin reference and processing version in server-only metadata.
- Use an idempotent upload job so retries do not create duplicate library items.
- Confirm the origin upload is complete and retrievable before publishing the library item.
- If upload fails, retain the item in a retryable processing state and clean temporary staging only after safe retry/retention rules permit.
- Telegram file IDs and channel/message identifiers remain server-side and must not appear in client JSON, URLs, telemetry or error messages.

The standard hosted Bot API's documented download size limit is a critical constraint for larger videos. Evaluate its documented upload/download limits against the selected media profiles. If videos exceed what the hosted API can reliably retrieve, evaluate the self-hosted Bot API server. Self-hosting introduces server operation, patching, security, storage and monitoring responsibilities and does not by itself solve range streaming or membership authorization.

### Step 5 — Publish

Only after Telegram origin upload and retrieval verification succeeds:

- Mark the internal video record as published.
- Expose permitted metadata and thumbnail according to the creator's audience/privacy policy.
- Keep all origin references private.
- Make the video eligible for entitlement-checked playback.
- Remove temporary staging data according to the approved retention policy.

If origin upload succeeds but metadata publication fails, a reconciliation job must detect and repair or clean up the orphaned origin object without exposing it.

## 3. Internal data model (logical only)

These are conceptual entities, not approved SQL table names or a migration.

### creator_library_videos

- Internal video UUID.
- Creator UUID.
- Title/description and creator-selected display metadata.
- Publication status: uploading, processing, published, failed, removed.
- Duration, dimensions, codec/profile, byte size and checksum.
- Thumbnail reference with its own access policy.
- Download permission (default false).
- Processing profile/version.
- Created, published, removed and updated timestamps.

### creator_video_origins (server-only)

- Internal video UUID.
- Provider identifier (Telegram adapter version).
- Telegram chat/channel ID.
- Telegram message ID.
- Telegram file ID and file metadata required to retrieve the object.
- Origin checksum/size verification result.
- Origin state and last verification timestamp.

This relation must be inaccessible to ordinary clients and exposed only to the narrow server-side adapter/gateway role. Do not place secrets in general-purpose video metadata responses.

### creator_video_uploads

- Opaque upload ID, creator ID and target video ID.
- Staging object reference.
- Expected and verified size/checksum.
- Upload state, chunk progress and lease expiry.
- Processing job ID and retry count.
- Failure reason code safe for display.
- Staging deletion deadline.

### media_delivery_sessions

- Opaque session ID.
- Viewer ID, video ID, creator ID and membership/entitlement reference.
- Operation: playback or download.
- Authorization generation, creation and expiry times.
- Revocation/revalidation state.
- Safe usage counters for rate/concurrency enforcement.

Never store a reusable bearer URL in the video row. Do not store raw long-lived grants. Store only hashes or opaque internal references where a secret is required.

## 4. Playback request and protected gateway

### Step 1 — Request playback

The client asks the Hot-noodles API to open a video by its internal video UUID. It does not supply a Telegram file ID or origin URL.

The API checks:

1. User authentication.
2. Video is published, not removed and belongs to the expected creator.
3. Viewer is not blocked or otherwise excluded under platform policy.
4. Current creator-specific exclusive membership is valid at server time.
5. Membership is not suspended, refunded, disputed, expired or revoked.
6. Any grace-period rule is active and explicitly configured.
7. Viewer has not exceeded playback concurrency/rate limits.

If authorized, issue a short-lived opaque playback session bound to viewer, video, operation and expiry. It is not a Telegram URL and cannot be used for another video or user.

### Step 2 — Stream through the gateway

The React player requests the Hot-noodles gateway endpoint using the playback session. The gateway revalidates session and entitlement before opening a new response and on each new Range request.

The gateway must:

- Resolve the internal video ID to server-only Telegram origin metadata.
- Retrieve media through the Telegram adapter or an approved temporary delivery cache.
- Support `HEAD` where required by the player, without leaking origin details.
- Support `GET` with byte-range requests if the origin/delivery layer can support it correctly.
- Return correct `206 Partial Content`, `Content-Range`, `Accept-Ranges`, `Content-Length` and media content type when range delivery is supported.
- Return `416 Range Not Satisfiable` for invalid ranges.
- Avoid sending the full file when the client requests a small range.
- Enforce a maximum response duration and bounded concurrency.
- Recheck membership, video publication, creator permission and session expiry for each new request.
- Abort upstream retrieval when the client disconnects where supported.
- Apply rate limits, per-account concurrency limits and global backpressure.
- Never include Telegram URLs, file IDs, bot token, private channel ID or origin response headers in client responses.

Do not claim byte-range support until it has been demonstrated end-to-end against the actual Telegram retrieval mode and target Android browsers.

### Step 3 — Range and seeking strategy: mandatory proof

There are three candidate retrieval strategies:

**A. Self-hosted Bot API local retrieval**

The adapter uses the self-hosted Bot API's documented local file retrieval capability where available. The worker/gateway reads the origin file from the controlled local filesystem or configured local download path and serves requested byte ranges.

- Potentially the most direct way to support range delivery.
- Requires durable local file availability, disk capacity, secure filesystem permissions and a deployment topology that makes the files available to the gateway.
- Must verify file lifecycle, path mapping, restart recovery, multi-instance access and whether local retrieval semantics remain stable for the selected Bot API version.

**B. Hosted Bot API retrieval into a temporary delivery cache**

The adapter retrieves the complete Telegram file server-side, verifies checksum/size, and stores it temporarily in a private cache/object store. The gateway serves byte ranges from that cache.

- Separates playback from Telegram's upstream behavior.
- Adds temporary duplicate storage, download time, bandwidth, cache eviction and cost.
- Must not become a permanent second library unless separately approved.
- Cache must be private, encrypted at rest where supported, keyed by internal video ID, and evicted under a documented TTL and capacity policy.
- The first viewer may experience a wait while the origin is fetched; measure this rather than assuming instant playback.

**C. Direct streaming relay from Telegram**

The gateway relays Telegram response bytes to the client.

- Lowest additional storage footprint.
- Acceptable only if upstream supports the required range/seek semantics and reliable long-lived delivery.
- If Telegram retrieval is full-file-only, a relay cannot honestly provide efficient random access/seeking. Do not fake `Accept-Ranges` or return incorrect `Content-Range` values.

The proof-of-concept must compare these approaches. Select the simplest method that meets measured startup, seek, concurrency, revocation and cost requirements. If none meets the target, keep Telegram as archive/origin and seek explicit approval for a separate streaming/object-storage delivery layer.

## 5. Download path

Playback and download are separate operations.

Before a download, the API/gateway must recheck:

- Authenticated viewer.
- Current creator-specific entitlement.
- Video still published and available.
- Creator's per-video download permission is currently enabled.
- Viewer is not blocked and has not exceeded download limits.
- The request uses a valid short-lived download session bound to that exact video and user.

If downloads are disabled, return a server-side denial even if the user calls the endpoint manually. Hiding the button is not access control.

When enabled, deliver the file through the protected gateway with an appropriate attachment response and safe filename. Never expose a Telegram origin URL. Use a separate rate/concurrency limit for downloads.

Once a member is authorized to download and receives the bytes, Hot-noodles cannot prevent copying or redistribution.

## 6. Expiry, revocation and active streams

The gateway must revalidate entitlement and media state on each new request/Range request. A long-lived playback response cannot be revoked instantly after bytes have left the server.

Proposed behavior, subject to proof:

- Membership expires or is revoked: deny new requests immediately; terminate an already-open stream within a bounded response lease (target no more than 60 seconds).
- Creator disables downloads: deny new download requests immediately; do not retroactively recall files already delivered.
- Creator removes a video: deny new requests immediately, mark media unavailable and enqueue origin deletion.
- Creator/account is suspended or viewer is blocked: deny new requests and terminate active delivery within the same bounded gateway lease.
- Gateway cannot verify entitlement or reach the authorization service: fail closed for new requests. Do not use stale cached membership data to grant access.
- A download already completed on the member's device cannot be recalled.

The proposed 60-second bound is a design target, not a verified capability. The implementation must test how active HTTP responses can be terminated and reauthorized under the chosen server runtime.

## 7. Caching, thumbnails and metadata

- Never use a public CDN cache for protected video responses.
- Protected video responses should use private/no-store cache policy unless a carefully designed authenticated private cache is explicitly reviewed and approved.
- Do not cache authorization decisions beyond their short validity window.
- Do not cache member-specific responses in shared browser, service-worker or intermediary caches.
- Thumbnail access follows the same audience policy as the associated video; non-members must not infer private content from thumbnail URLs or metadata.
- Public library teasers, if introduced, must be explicit creator-published metadata and separate from protected video records.
- Strip sensitive origin identifiers from errors and telemetry.
- Avoid video bytes, signed URLs, playback grants and Telegram identifiers in analytics, logs and crash reports.

## 8. Worker, queue and failure handling

The upload/processing/origin pipeline is asynchronous and must use durable jobs.

Required job states:
- queued
- validating
- processing
- uploading_origin
- verifying_origin
- publishing
- completed
- retry_wait
- failed
- cancelled

Requirements:

- Every job has an idempotency key and stable internal upload/video ID.
- Retries use bounded exponential backoff with jitter for transient network/provider errors.
- Permanent validation failures are not retried automatically.
- A worker lease prevents two workers from processing the same job concurrently.
- Expired leases are recoverable.
- Origin upload retries must detect prior success to avoid duplicate Telegram messages.
- Publish only after origin verification.
- A scheduled reconciliation task detects stale jobs, orphaned staging objects and origin records missing from metadata.
- Queue poison messages go to a dead-letter state for operator review.
- Enforce creator and global storage/processing quotas to avoid resource exhaustion.

## 9. Hosting and infrastructure implications

This media architecture needs persistent compute for at least the gateway and likely a processing worker. Supabase Edge Functions are not an appropriate general-purpose long-running video proxy or FFmpeg worker.

Possible deployment shapes:

1. **Managed media processing + managed gateway/runtime:** lower operations burden, but requires cost and provider review.
2. **A small dedicated VPS/container service:** gateway, Telegram adapter and worker can be operated together initially if resource isolation, disk, queue durability, concurrency and security are adequate.
3. **Separate gateway and worker services:** stronger isolation and independent scaling once upload/transcoding and viewer traffic justify it.

Do not provision a VPS just because the app exists or to handle ordinary database traffic. A persistent host is justified only when the Telegram adapter/gateway/worker is ready to be validated and a costed workload requires it.

The hosting plan must account for:
- Upload and download bandwidth in both directions.
- Video processing CPU and memory.
- Temporary disk/staging/cache capacity.
- Queue persistence and retry behavior.
- Telegram Bot API deployment mode.
- Gateway concurrency and long-lived HTTP response limits.
- TLS, secrets management, firewalling and patching.
- Monitoring, backups and recovery.
- Regional latency for Uganda/East Africa and target member locations.
- Provider costs at representative upload volume, library size and simultaneous viewers.

No final server size, monthly budget, provider or region is selected here. Do not infer that the current GitHub Pages + Supabase application hosting can deliver long videos by itself.

## 10. Security boundaries

- Telegram bot token stored only in a server-side secrets manager/environment, never in React, GitHub Pages build variables exposed to the browser, repository files or logs.
- Private channel/chat identifiers and file identifiers stored only in a restricted server-side table/configuration.
- Separate least-privilege service roles for API authorization, origin adapter, worker and gateway where practical.
- The gateway must not be an open proxy: it accepts only internal video IDs and authenticated Hot-noodles sessions.
- Prevent SSRF by not accepting arbitrary upstream URLs from clients or database fields that creators can edit.
- Validate path, range, filename and content-type inputs; reject path traversal and malformed range headers.
- Rate-limit upload creation, chunk writes, processing jobs, playback sessions and downloads.
- Use signed webhook validation if Telegram-related callbacks or external payment webhooks are added.
- Restrict access to origin metadata and audit privileged access.
- Rotate bot credentials and support revocation without exposing them to client code.
- Never log access tokens, bot tokens, raw playback grants, Telegram file IDs, channel IDs or media contents.
- Ensure creator deletion/account deletion workflows also remove origin media and derived thumbnails according to retention/legal requirements.

## 11. Observability and operational metrics

Collect privacy-safe aggregate metrics only:

- Upload completion rate and retry rate.
- Processing duration/failure reason categories.
- Origin upload/retrieval success and latency.
- Time to first byte and time to first frame.
- Rebuffer ratio and seek success.
- HTTP Range response correctness.
- Concurrent active streams and gateway saturation.
- Bytes delivered per video and per time period.
- Membership authorization denial categories.
- Download volume and creator download-policy denials.
- Staging/cache capacity and cleanup backlog.
- Telegram/API error rates and queue age.

Do not collect video content, private Telegram identifiers, user playback tokens or unnecessary per-frame viewing behavior. Retention and aggregation periods require privacy review. Operational monitoring/alerting remains part of the later finishing/release-readiness work, not a reason to activate alerts now.

## 12. Required isolated proof-of-concept

Before implementation approval, use synthetic/test creator videos and test memberships only.

### Upload
- Upload representative short and long videos over mobile networks.
- Interrupt/resume uploads.
- Validate actual duration/codec/size and reject tampered client metadata.
- Verify origin upload, duplicate retry handling and cleanup.
- Compare hosted and self-hosted Bot API behavior against intended media sizes.

### Playback
- Test Android Chrome and representative devices/networks.
- Test startup, first frame, seeking forward/backward, pause/resume and reconnect.
- Verify Range headers and actual partial-byte delivery, not only status codes.
- Test one and multiple concurrent viewers.
- Revoke membership during playback and verify new requests are denied and active response ends within the defined bound.
- Verify no Telegram identifiers or origin URLs appear in browser network traffic.

### Download
- Verify creator-disabled downloads are denied server-side.
- Verify enabled downloads require a current membership and a new authorized download session.
- Verify download resumes/ranges if supported and rate limits work.

### Resilience and cost
- Restart gateway, worker and Bot API services during queued and active operations.
- Verify jobs recover and origin records reconcile without duplicate publication.
- Measure CPU, memory, disk, network egress/ingress, Telegram limits and monthly cost at realistic concurrency.
- Verify deletion, staging TTL and temporary cache eviction.

The general Hot-noodles app-wide testing phase remains postponed. These are future isolated media proof-of-concept gates and must be explicitly authorized before execution.

## 13. Decisions still open

- Hosted Bot API or self-hosted Bot API server.
- Whether self-hosted Bot API local file retrieval is suitable for gateway range reads.
- Whether a temporary private delivery cache is needed.
- Staging storage provider and TTL.
- Managed transcoding versus a dedicated FFmpeg worker.
- Supported formats, maximum duration, size, resolution and bitrate.
- Gateway hosting provider, region and monthly cost ceiling.
- Maximum concurrent uploads, processing jobs, streams and downloads.
- Final membership plan/payment terms and creator revenue/payout policy.
- Exact active-stream termination bound and authorization revalidation interval.
- Media retention, deletion, backups and moderation workflow.

Do not silently choose these implementation values. Bring costed options and proof-of-concept evidence for approval.

## 14. Explicit non-goals

- No Telegram API calls from the browser.
- No Telegram credentials, channel IDs, file IDs or origin URLs in client responses.
- No direct public Telegram links.
- No open proxy or arbitrary URL fetch.
- No assumption that Telegram is a CDN or supports byte ranges for the selected retrieval method.
- No public video bucket or long-lived reusable playback URL.
- No Edge Function as a long-running video proxy/transcoder.
- No claim that downloads can be prevented from being copied.
- No live payment activation, database migration, infrastructure provisioning, deployment, PR merge or production release in this documentation phase.
