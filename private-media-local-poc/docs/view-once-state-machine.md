# View Once state-machine reference

**Status:** isolated, process-local proof of concept. It is not wired to the React application, HTTP gateway, Supabase, or production storage. No migration has been applied.

## Product rules represented

- One owner status is the rail grouping. Each status may contain at most six published, unexpired clips.
- Every clip has its own publication timestamp and expiry exactly 12 hours later. Publishing a newer clip does not extend older clips.
- A clip duration is limited to 10 seconds.
- The rail is viewer-specific: expired, removed and already-completed clips are omitted. A cube is present only while at least one unexpired clip remains unseen. The owner can still see their own unexpired management state.
- The repository stores opaque relative storage object keys only. It does not return a public or signed URL.
- A viewer obtains a short claim lease before playback. Only one device for the same viewer/clip can hold a live lease at a time. A different viewer has an independent claim.
- An interrupted claim can be released or reclaimed after its lease expires. Buffering and claim creation do not consume the clip.
- A completed claim is permanent for that viewer and clip. A second claim is denied.
- Private replies are addressed to the clip owner. Only the owner and the individual sender can read a reply. There is no public comment surface or group conversation.

## Trust and completion boundary

The complete-clip operation is an internal trusted-service operation, not a client endpoint. The local proof requires an explicit playback-completed signal to make the transition visible in tests. A production gateway must own and validate the completion event against the active playback lease and media timeline; it must never accept a bare client boolean as proof. The exact natural-completion threshold and handling of playback-rate manipulation must be finalized during gateway integration.

A browser/PWA cannot guarantee screenshot or screen-recording prevention. The model does not claim otherwise.

## Concurrency and production requirements

The in-memory adapter serializes transitions to test the state machine, but it is not durable and does not coordinate multiple processes. A production implementation must enforce these invariants in PostgreSQL transactions:

1. Clip publication and the six-live-clip cap are atomic per status/owner.
2. Clip expiry is immutable: published_at + 12 hours.
3. Claim acquisition is an atomic insert-or-lease-takeover with a unique (viewer_id, clip_id) key. A live lease cannot be taken by another device for that viewer.
4. Completion is a compare-and-set from the matching active lease to completed. Concurrent completion/release/expiry has one winner.
5. Every media byte request is authorized against the current clip state, viewer claim and lease. No signed URL or client cache is an authorization boundary.
6. Reply insert/read operations check the exact sender/owner identities. No public or authenticated direct table access is granted.
7. Expiry cleanup is asynchronous housekeeping only; authorization checks expiry synchronously and never depend on a cleanup job.

The future migration belongs in the existing non-exposed private_media schema and must use the restricted gateway role established by the preceding private-media migration. Keep View Once claim state entirely separate from Creator Library memberships and playback sessions. Do not reuse creator entitlements for View Once.

## Explicitly not included

- No production schema migration or Supabase project change.
- No media upload, transcoding, playback gateway route, push notification or React rail/viewer UI.
- No creator membership, billing, payments, wallet, boost credits or payouts.
- No absolute capture-prevention guarantee.
