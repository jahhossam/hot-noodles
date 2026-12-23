> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Creator Library — Upload and Publishing Pipeline

**Status:** Proposed product, engineering and operations contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/creator-library-experience.md`
- `docs/creator-library-telegram-gateway.md`
- `docs/creator-library-audience-access-rules.md`
- `docs/creator-library-moderation-and-rights-workflow.md`
- `docs/media-infrastructure-decision.md`

This document defines the creator upload lifecycle from file selection through protected publication in the Telegram-backed library. It does not implement upload APIs, workers, database migrations, transcoding, Telegram integration or production storage changes.

## 1. Goals and non-goals

### Goals
- Provide a reliable mobile-first upload flow for large creator videos on variable mobile networks.
- Support resumable uploads and explicit recovery after interruption.
- Validate media before it becomes available to members.
- Keep Telegram as a private origin/archive behind the Hot-noodles backend gateway.
- Publish only fully processed, validated and authorized media.
- Make processing, failure, retry and deletion states understandable to creators.
- Prevent duplicate uploads, orphaned Telegram files and partially published items.
- Enforce creator membership, library ownership and per-video download policy independently of upload state.

### Non-goals
- Video posts in Home, Following, Discover or Saved feeds.
- Public video previews in the initial release.
- View Once status uploads; that is a separate Supabase-private-storage lifecycle.
- Public or direct Telegram media URLs.
- Client-side control of Telegram credentials or file identifiers.
- Live transcoding inside Supabase Edge Functions.
- Automatic publication before processing and policy checks complete.

## 2. Upload lifecycle

Each library item follows an explicit server-authoritative state machine:

`draft → upload_reserved → uploading → uploaded_private_staging → validating → processing → ready_for_review → published`

Failure and exit states:
- `upload_failed`: upload could not be completed.
- `validation_rejected`: file violates a technical or policy constraint.
- `processing_failed`: validation passed but derivative generation failed.
- `publication_blocked`: moderation, account, entitlement or policy gate prevents publication.
- `cancelled`: creator cancelled before publication.
- `removal_pending`: published item is being removed and origin cleanup is queued.
- `removed`: no longer accessible; deletion/retention workflow has completed as far as the platform can verify.

The server owns every transition. The client may request an action but cannot set a state directly. Transitions must be idempotent and guarded by item version, upload session ID and fencing token so stale clients/workers cannot overwrite newer state.

## 3. Creator upload experience

### Library entry and preparation
- Creator opens their own library management surface.
- Show available upload constraints before file selection.
- Explain that the video is private to entitled members after publication.
- Explain whether downloads are disabled by default.
- Explain that uploading does not immediately publish the video.
- Allow selection from Android device media/files using supported browser/PWA file-picker capabilities.
- Do not imply background upload continues reliably after the browser is closed or the operating system suspends the app.

### Upload form
Collect only necessary creator-controlled metadata:
- Video file.
- Title.
- Optional description.
- Optional creator-selected cover frame/image.
- Per-video download permission, default off.
- Optional publication choice: publish when processing completes or keep as draft for manual publication, if this workflow is approved.

Do not expose internal storage, Telegram, worker, codec or object identifiers.

### Upload states visible to creator
- Preparing.
- Uploading with progress.
- Paused/interrupted.
- Resuming.
- Upload received.
- Validating.
- Processing.
- Ready to publish.
- Published.
- Failed with retry guidance.
- Rejected with a safe, actionable reason.
- Cancelled.
- Removal pending.
- Removed.

Progress must distinguish bytes uploaded from server-side validation/processing. Do not show a fabricated percentage for work whose progress is unknown.

## 4. Technical constraints and admission control

Exact upload limits are not approved in this document. Before implementation, measure realistic Android source files, mobile network behavior, Telegram upload mode and gateway capacity.

The launch policy must define:
- Maximum source file size.
- Maximum duration.
- Allowed container formats.
- Allowed video and audio codecs.
- Maximum dimensions and frame rate.
- Maximum bitrate and audio parameters.
- Maximum concurrent uploads per creator.
- Maximum total storage per creator/account.
- Upload session idle timeout and expiry.
- Allowed cover image formats and dimensions.
- Supported network interruption/retry behavior.

Admission checks occur before reserving substantial storage:
1. Authenticate the creator.
2. Verify creator owns the target library.
3. Verify account and library are eligible to upload.
4. Check current quota and concurrent-upload limits.
5. Validate declared file size and metadata as preliminary hints only.
6. Reserve a bounded upload session and quota.
7. Enforce actual received byte count server-side.
8. Reject files exceeding limits, including files whose client metadata was falsified.

Do not choose arbitrary numeric limits until the media PoC and operating budget establish them. Do not rely on filename extension or browser-reported MIME type as proof of media format.

## 5. Resumable upload protocol

The upload design must tolerate mobile network changes, app suspension and retries.

Recommended logical flow:
1. Client requests an upload reservation for a specific library item and source metadata.
2. Server creates a unique upload session with expiry, expected constraints and a fencing generation.
3. Client uploads bounded chunks/parts to private temporary staging.
4. Server acknowledges each accepted part with an authoritative offset/part receipt.
5. On interruption, client asks server for authoritative received-part state.
6. Client resumes only missing parts.
7. Client requests finalization.
8. Server verifies all expected parts, byte count and checksums before accepting the staged source.
9. Session is atomically closed to further writes and queued for validation.

Requirements:
- Chunk/part writes must be idempotent.
- Repeated finalization requests must not create duplicate jobs or Telegram files.
- A stale upload session cannot finalize after cancellation or a newer replacement upload.
- Use per-session quotas and expiry.
- Bind upload session to the authenticated creator and exact library item.
- Do not place long-lived upload credentials in logs, analytics or shareable URLs.
- Avoid exposing a broad Storage service key or Telegram credential to the browser.
- If a direct-to-storage upload grant is used, scope it to a single object/session and short lifetime; verify actual object ownership, size and checksum on finalization.
- If the chosen Telegram Bot API mode cannot safely support resumable upload, stage the source privately first and transfer it server-side rather than making Telegram the browser upload endpoint.

The exact chunk protocol and staging provider remain open pending implementation architecture and load/cost analysis.

## 6. Private staging and Telegram origin transfer

Telegram is the private origin/archive, not the public delivery layer.

Recommended flow:
1. Receive source into private, temporary staging.
2. Validate source bytes and metadata.
3. Generate approved playback derivatives and thumbnail assets using a dedicated media worker.
4. Transfer approved original and required derivatives to the private creator-controlled Telegram destination through server credentials.
5. Persist Telegram message/file references only in server-side protected records.
6. Verify the origin transfer succeeded and that the backend can retrieve the expected media.
7. Mark the media package ready for publication only after all required assets are confirmed.
8. Delete temporary staging files after successful transfer and verification, subject to retry and retention rules.

Do not publish based only on a Telegram upload success response if derivative transfer, metadata persistence or gateway retrieval has not been verified.

The Telegram destination must:
- Be private and controlled by the platform.
- Have narrowly scoped bot permissions.
- Be inaccessible to ordinary users.
- Not be used as a public sharing destination.
- Keep bot tokens, chat/channel IDs, message IDs and file IDs server-side.
- Have documented ownership, backup, access and deletion procedures.

The platform must decide whether each creator has a dedicated private Telegram destination or whether creators share a platform-controlled private archive with strict tenant isolation in metadata and gateway authorization. This choice requires threat-model and operational review; never assume Telegram channel membership is the app entitlement check.

## 7. Validation and processing

Validation must inspect actual file content, not just browser metadata.

### Source validation
- Detect actual container and stream types.
- Verify decodability.
- Verify duration, dimensions, frame rate and bitrate.
- Reject malformed, truncated or unsupported media.
- Enforce maximum byte and duration limits.
- Detect unexpected extra streams or unsupported tracks.
- Apply malware/security scanning where appropriate to the file handling environment.
- Record source checksum and validation tool/version.

### Processing
A dedicated worker pipeline should:
- Normalize media into the approved playback profile(s).
- Produce a mobile-friendly rendition suitable for constrained networks.
- Generate poster/thumbnail assets.
- Optionally produce additional renditions only when adaptive streaming is supported and justified.
- Preserve aspect ratio and avoid unintended cropping.
- Normalize orientation metadata.
- Apply safe audio/video track handling.
- Record output checksums, codec parameters, dimensions, duration and worker version.

Do not transcode in a Supabase Edge Function. The previously documented Edge Function CPU and memory limits make it unsuitable for sustained video processing. Use a dedicated worker or managed media-processing service when the architecture and budget are approved.

The first release should prefer a small, measured set of playback renditions over an unnecessarily complex encoding ladder.

## 8. Cover frame and thumbnail behavior

- Creator may choose a cover frame from the video or upload an allowed cover image.
- Cover selection is metadata for the private library; it does not make the cover public.
- The server validates and normalizes uploaded cover images.
- Generated thumbnails are stored and delivered under the same private access policy as the associated video.
- Public profile and offer surfaces must not embed private covers.
- If a future public teaser is approved, it must be a separately published derivative with a separate audience state and moderation review.
- A creator may replace a cover without re-uploading the original video, subject to authorization and processing.
- Thumbnail generation failure blocks publication if a required poster cannot be produced; allow retry without requiring a new source upload.

## 9. Publication gates

An item can become published only when all required checks pass:

1. Creator account and library remain eligible.
2. Upload session is complete and closed.
3. Source size and checksum are verified.
4. Technical validation passes.
5. Required playback derivative(s) are ready and verified.
6. Required thumbnail/cover is ready.
7. Telegram origin/archive transfer is complete and verified.
8. Protected gateway can resolve the server-side media reference.
9. Item metadata and per-video download permission are saved.
10. Applicable moderation/policy checks do not block publication.
11. The creator has explicitly chosen publication, or has enabled an approved publish-after-processing setting.
12. Publication transaction atomically exposes the item to entitled members and no public audience.

Publication must not be partially visible. If any dependency fails, retain a private processing/draft state and expose no playback URL.

## 10. Worker orchestration and reliability

Use durable jobs with idempotency and explicit leases. Do not rely on a browser tab remaining open to complete processing.

Suggested job stages:
- `validate_source`
- `generate_derivatives`
- `generate_thumbnail`
- `transfer_origin`
- `verify_origin`
- `finalize_publication`
- `cleanup_staging`

Requirements:
- Unique job identity per item version and stage.
- Idempotency key for each side effect.
- Worker lease with expiry and fencing token.
- Bounded retries with backoff for transient failures.
- Dead-letter/manual-recovery state after retry exhaustion.
- No infinite retry loop for invalid media or permanent permission failures.
- Persist stage outputs and checksums so retries do not repeat completed expensive work unnecessarily.
- Detect duplicate Telegram transfers before retrying uncertain operations.
- Reconcile database state against Telegram origin references.
- Make partial failure visible to authorized operators without exposing internal details to creators.
- Ensure a removed/cancelled item cannot be published by a late worker.

## 11. Cancellation, replacement and deletion

### Creator cancels before upload completion
- Mark the upload session cancelled server-side.
- Reject further chunk writes and finalization.
- Queue deletion of temporary staging parts.
- Release reserved quota only after cleanup is confirmed or accounted for.
- Keep a minimal idempotency record to reject late retries.

### Creator replaces a failed/draft source
- Create a new item version or upload generation.
- Keep the previous generation isolated until the replacement is verified.
- Never let a stale worker publish the previous generation over the replacement.
- Clean up abandoned staging and origin assets according to retention policy.

### Creator removes a published item
- Apply the immediate restriction flow defined in the audience-access and moderation documents.
- Block new catalogue, thumbnail, playback, Range and download requests.
- Revoke gateway sessions where supported.
- Queue Telegram origin and derivative deletion.
- Verify deletion and record failures for authorized operations.
- Do not claim deletion from backups or Telegram systems until confirmed.

### Creator deletes their account
- Follow the account deletion and library retention policy.
- Stop new uploads and invalidate active upload sessions.
- Cancel or fence workers.
- Remove or retain origin assets according to approved legal, member-entitlement and retention rules.
- Do not leave accessible media without an eligible owner and authorization record.

## 12. Quotas, storage accounting and creator feedback

Track separately:
- Reserved upload bytes.
- Temporary staging bytes.
- Original source bytes.
- Processed derivative bytes.
- Thumbnail/cover bytes.
- Telegram archive usage where measurable.
- Failed/abandoned upload bytes awaiting cleanup.

Quota accounting must be server-authoritative and transaction-safe. A retry must not reserve the same bytes twice. Cleanup must reconcile reservations and actual usage.

Creator UI should show:
- Current upload constraints.
- Upload progress and retry state.
- Processing state.
- Published library item count.
- Available quota or a clear limit message, if quotas are enabled.
- A helpful explanation when upload is blocked or storage capacity is unavailable.

Do not expose internal Telegram quota, bucket IDs or infrastructure credentials.

## 13. Security and privacy requirements

- All upload reservation, chunk, finalization, metadata and removal operations require authenticated authorization.
- Verify creator ownership on every mutation.
- Use short-lived, narrowly scoped upload capabilities where required.
- Never expose Supabase service-role credentials, Telegram bot tokens or origin identifiers.
- Keep temporary staging private and inaccessible to public clients.
- Protect media-worker queues and artifacts.
- Validate media in an isolated processing environment with resource and time limits.
- Prevent path traversal, archive/decompression abuse and unbounded parser resource consumption.
- Do not log raw media bytes, private URLs, bearer tokens or personal content.
- Use checksums to detect corruption and duplicate transfers.
- Recheck item state and generation before each publication side effect.
- Enforce tenant isolation at every database, storage, worker and gateway boundary.
- Apply moderation restrictions before publication and during subsequent access.

## 14. Operational monitoring and recovery

Operational tooling should identify:
- Upload sessions stuck in uploading.
- Expired reservations with remaining staging objects.
- Validation or processing jobs past expected duration.
- Worker leases that expired.
- Origin transfer success without database confirmation.
- Database references to missing Telegram assets.
- Telegram assets without a live database reference.
- Failed thumbnail or derivative cleanup.
- Quota reservation/accounting mismatches.
- Items that appear published while a required asset is missing.

Recovery actions must be audited and idempotent. Do not expose an administrative control that can bypass publication checks or entitlement authorization.

## 15. Initial release scope recommendation

Keep the first release narrow:
- One video per upload session.
- Resumable private staging.
- One approved mobile playback profile.
- One generated poster plus optional creator-selected cover.
- Private Telegram archive behind the backend gateway.
- Manual creator publication after processing.
- Downloads off by default, configurable per video.
- No public video previews.
- No bulk uploads, scheduled publishing, public video posts or advanced adaptive streaming until the initial pipeline is measured and stable.

This is a proposed scope, not an approved numeric capacity or final implementation design.

## 16. Acceptance criteria

- Creator can start an upload and see accurate byte progress.
- Interrupted upload can resume from server-confirmed state without restarting completed chunks.
- Duplicate retries do not create duplicate items, jobs or Telegram transfers.
- Invalid or oversized media is rejected server-side.
- Browser-supplied MIME type and duration are not trusted as validation.
- Processing occurs outside Supabase Edge Functions.
- Source, derivatives and thumbnails remain private before publication.
- Telegram credentials and origin identifiers never reach the client.
- Publication waits for validation, processing, origin verification and policy gates.
- Failed processing can be retried without uploading the source again when staging remains valid.
- Cancellation fences late workers and triggers staging cleanup.
- Removal blocks access before asynchronous origin deletion.
- Quota accounting is idempotent and reconciled.
- No library video appears in ordinary photo feeds.
- No public preview is created in the initial release.

## 17. Decisions requiring owner approval

1. Maximum upload file size and duration.
2. Accepted container, codec, resolution, frame-rate and bitrate limits.
3. Staging provider and resumable chunk protocol.
4. Dedicated per-creator Telegram destination versus shared private archive with tenant isolation.
5. Hosted versus self-hosted Telegram Bot API mode.
6. Media worker hosting/provider and operating budget.
7. Playback rendition profile and whether adaptive streaming is required.
8. Creator quota model and concurrent upload limit.
9. Automatic publication after processing versus manual publication (recommend manual initially).
10. Temporary staging retention and abandoned-upload cleanup window.
11. Source retention policy after derivative generation and Telegram archive verification.
12. Moderation screening required before publication and escalation behavior.

Do not silently convert these proposals into implementation decisions. No code, database migration, Telegram bot setup, worker deployment, tests, payment activation, production change or PR merge is authorized by this document.
