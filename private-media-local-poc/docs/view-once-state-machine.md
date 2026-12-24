# View Once state-machine reference

**Status:** the local HTTP gateway supports both an in-memory test adapter and a PostgreSQL-backed state repository. A versioned migration is committed and validated against disposable PostgreSQL in CI; it has not been applied to either hosted Supabase project. The React rail/viewer UI is not implemented. The gateway has a server-validated completion gate, but it is not cryptographic proof that a person watched the video.

## Product rules represented

- One owner status is the rail grouping. Each status may contain at most six published, unexpired clips.
- Every clip has its own publication timestamp and expiry exactly 12 hours later. Publishing a newer clip does not extend older clips.
- A clip duration is limited to 10 seconds.
- The rail is viewer-specific: expired, removed and already-completed clips are omitted. A cube is present only while at least one unexpired clip remains unseen. The owner can still see their own unexpired management state.
- The repository stores opaque relative storage object keys only. It does not return a public or signed URL.
- A viewer obtains a short claim lease before playback. Only one device for the same viewer/clip can hold a live lease at a time. A different viewer has an independent claim. The gateway returns a clip-path-scoped HttpOnly cookie and stores only its SHA-256 hash with the lease.
- An interrupted claim can be released or reclaimed after its lease expires. Buffering and claim creation do not consume the clip.
- A completed claim is permanent for that viewer and clip. A second claim is denied.
- Private replies are addressed to the clip owner. Only the owner and the individual sender can read a reply. There is no public comment surface or group conversation.

## Current local gateway integration

The existing upload/finalize/validate/publish flow now registers newly published View Once clips in this same status repository. Seeded fixture clips use the same path. The local gateway exposes:

- `GET /api/view-once/rail` — viewer-specific statuses, available counts and safe clip metadata (ID, declared duration, publication and expiry timestamps; never storage keys).
- `POST /api/view-once/:clipId/claim` — obtains a 30-second viewer/device lease.
- `POST /api/view-once/:clipId/start` — verifies the viewer and cookie, then records the server playback-start time after the player actually starts.
- `DELETE /api/view-once/:clipId/claim?leaseId=...` — releases an interrupted claim.
- `DELETE /api/view-once/:clipId` — owner-only logical removal; new media requests are denied immediately and byte cleanup is deferred.
- `POST /api/view-once/:clipId/replies` — a viewer with a live claim or completed view can send a private reply (maximum 1,000 characters).
- `GET /api/view-once/:clipId/replies` — only the clip owner and its viewer can read the private reply thread.
- `GET|HEAD /media/view-once/:clipId` — every request requires the current path-scoped lease cookie and retains byte-range support. Neither HEAD nor media preloading starts the playback timer.
- `POST /api/view-once/:clipId/complete` — consumes the claim only when the same cookie is active and at least 90% of the declared clip duration has elapsed since the explicit play handshake. Early completion attempts return 409; successful completion clears the cookie.

With the default local configuration, state remains in process memory and uses a deterministic fixture clock. With `ACCESS_REPOSITORY=postgres`, the gateway selects `PostgresViewOnceRepository` and rehydrates published clip metadata from PostgreSQL after process restart. The claim endpoint verifies Supabase Auth, then issues a path-scoped HttpOnly cookie whose SHA-256 hash is stored with the active lease. Every native video/Range request revalidates that cookie against the live database lease, so an HTML video element does not need to expose an access token or construct a signed URL. The rail response does not yet include profile-image metadata, and there is no React rail/viewer UI. The 90% elapsed-time threshold is a conservative initial policy based on declared duration, not a proof of human attention; a modified client could still wait and forge an ended event.

## Durable View Once upload pipeline

The View Once upload path now uses `private_media.view_once_upload_sessions` through the same PostgreSQL repository selected by the gateway. It does not use the process-local Creator Library upload-session map.

- Session creation binds a preallocated clip/asset ID to the authenticated owner and the owner's active status. The database stores expected byte size, SHA-256, MP4 content type, duration in milliseconds, expiry, and opaque staging/final object keys.
- The upload request uses a compare-and-set transition from `created` to `receiving`, streams bytes into private staging storage, and verifies exact byte count and SHA-256 before moving to `uploaded`. A competing request cannot reserve the same session.
- An optional owner-only JPEG cover frame is separately staged under a dedicated private prefix and attached through an `uploaded` to `uploaded` compare-and-set.
- Finalization takes a single `finalizing` reservation, promotes immutable objects to dedicated private View Once prefixes, verifies promoted object size, and persists `finalized`. If a process stops mid-promotion, a five-minute stale lease can be reclaimed once; already-promoted objects are rechecked by size and SHA-256 so the operation can resume without duplicating or losing media. Cleanup is fenced to the current lease owner.
- Validation checks object existence, size, SHA-256, MP4 `ftyp` container signature, declared duration bounds, and the declared MP4 content type. Passing validation is persisted as `validated`; failed validation is persisted as `rejected`.
- Publication is a single PostgreSQL transaction: it locks the upload session and owner status, enforces the six-unexpired-clip cap, inserts the published clip with its own 12-hour expiry, and transitions the upload session to `published`. A second concurrent publication cannot create a duplicate clip.
- Temporary upload-session expiry only blocks unfinished upload stages. It does not make an already-finalized, validated media asset unpublishable.

This is an integrity and lifecycle proof of concept, not a production media-processing pipeline. The current validation checks the MP4 container signature but does not probe the actual encoded duration, decode every frame, transcode, scan for malicious content, or generate a cover frame automatically. A separately isolated media worker must perform those tasks before production. The HTTP PoC's upload size cap is intentionally small and is not yet a product upload limit.

## Trust and completion boundary

The browser's ended event is only a completion signal, not proof by itself. The gateway verifies the active cookie-bound lease, records the start time through a separate authenticated play handshake (not HEAD or media preloading), checks the clip is still published/unexpired, and requires at least 90% of the declared duration to have elapsed before consuming the claim. This prevents immediate client-forged completion and ensures HEAD/claim creation alone do not consume a view. It cannot prove human attention or prevent a modified client from waiting and then forging an ended event. The 90% threshold is provisional; playback-rate manipulation and stronger segment-level evidence remain future hardening work. Actual encoded duration must be established by server-side media probing before production.

A browser/PWA cannot guarantee screenshot or screen-recording prevention. The model does not claim otherwise.

## Concurrency and production requirements

The in-memory adapter serializes transitions for deterministic tests. `PostgresViewOnceRepository` implements the durable transitions under the restricted `private_media_gateway` role. The migration creates private status, clip, claim and reply tables with RLS + FORCE RLS, no client-role schema/table access, and least-privilege gateway grants. Claim rows bind the lease to a 32-byte hashed HttpOnly cookie; completion and release clear that credential. The implementation enforces these invariants in PostgreSQL transactions:

1. Clip publication and the six-live-clip cap are atomic per status/owner.
2. Clip expiry is immutable: published_at + 12 hours.
3. Claim acquisition is an atomic insert-or-lease-takeover with a unique (viewer_id, clip_id) key. A live lease cannot be taken by another device for that viewer.
4. Completion is a compare-and-set from the matching active lease to completed, requiring a server-observed playback start and 90% elapsed declared duration. Concurrent completion/release/expiry has one winner.
5. Every media byte request is authorized against the current clip state, viewer claim and lease. No signed URL or client cache is an authorization boundary.
6. Reply insert/read operations check the exact sender/owner identities. No public or authenticated direct table access is granted.
7. Expiry cleanup is asynchronous housekeeping only; authorization checks expiry synchronously and never depend on a cleanup job.

The migration belongs in the existing non-exposed `private_media` schema and uses the restricted gateway role established by the preceding private-media migration. Keep View Once claim state entirely separate from Creator Library memberships and playback sessions. Do not reuse creator entitlements for View Once.

## Explicitly not included

- No hosted Supabase migration has been applied; the committed migration is exercised only against disposable CI PostgreSQL.
- No transcoding, server-side encoded-duration probe, stronger segment-level playback proof, push notification or React rail/viewer UI.
- No creator membership, billing, payments, wallet, boost credits or payouts.
- No absolute capture-prevention guarantee.
