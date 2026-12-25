# View Once media processing — isolated proof of concept

**Status:** local/CI technical prototype; not connected to upload finalization, the gateway, or production publishing.

## Product invariants

- View Once source duration is capped at **10 seconds**, enforced from FFprobe's actual stream/container metadata rather than the client declaration.
- View Once remains a separate product from Creator Library. It does not inherit Creator Library duration, membership, download, or moderation rules.
- The React View Once uploader now uses Supabase TUS resumable chunks rather than the old whole-body PUT path. The legacy 2 MiB PUT route remains only for existing local integration fixtures.
- The current 50 MiB View Once limit is a **technical safety ceiling** aligned with the private bucket limit, not a final user-facing product policy.
- The 10-second duration cap is unchanged. The final file-size policy still needs product and real-device/network measurements.

## Prototype behavior

`scripts/process-view-once-fixture.mjs` is a standalone, local worker-contract experiment. It:

1. Invokes FFprobe with argument arrays (no shell interpolation) and a bounded process deadline/output.
2. Requires an MP4-family container, exactly one video stream, at most one audio stream, and no other stream types.
3. Enforces the actual ten-second duration and a provisional parser-safety dimension envelope.
4. Transcodes to H.264, yuv420p, at most 1280 × 1280, 30 fps, AAC audio when present, metadata stripped, MP4 fast-start.
5. Decodes the complete output again, generates a poster, and probes the poster.
6. Returns output hashes and sizes. It does not publish, write database state, or grant playback access.

This prototype is intentionally separate from the HTTP request process. Production must run equivalent processing in an isolated, non-root worker with CPU, memory, disk, wall-clock and output-size limits, pinned patched FFmpeg/FFprobe builds, immutable quarantine inputs, idempotent jobs, leases/heartbeats, and fail-closed state transitions. The prototype's Node process timeout is not a substitute for OS/container sandbox limits.

## TUS upload implementation in the integration draft

The draft branch `feature/view-once-tus-uploads` implements the first resumable upload path:

- The gateway creates the durable owner-bound upload session and chooses the exact `staging/view-once/<session UUID>` object key. The browser cannot choose another bucket or path.
- React sends 6 MiB TUS chunks directly to the Supabase Storage resumable endpoint, reports progress, and uses HEAD offsets to resume after an interrupted chunk. Supabase's TUS Location is a bearer capability: possession permits reading upload-progress metadata with HEAD, while Storage RLS separately rejects cross-owner chunk mutation and private-object reads. The client therefore keeps the URL only in tab-scoped sessionStorage, namespaced by the signed-in user and upload session, and clears it on cancellation/completion.
- A new Storage RLS function checks the authenticated owner, exact staging key, active status/session state, expiry, MP4 metadata and expected-size ceiling on authenticated Storage operations that evaluate row policies. The TUS upload URL itself is a bearer capability, so HEAD may disclose its upload offset if that URL is exposed; cross-owner PATCH and private-object reads are tested separately. Owner-scoped SELECT/INSERT/UPDATE policies include restrictive guards for public, anonymous and authenticated roles so older broad Storage policies cannot widen access.
- A Storage trigger prevents a client from renaming or moving a staging object out of its reserved path. Only the trusted server-side service role can move it into the private quarantine prefix after verification; deletion guards also prevent other users from removing active staging objects.
- The owner-only completion endpoint checks the stored object size and streams it through SHA-256 verification before the upload session can be finalized and enqueued.
- Owner cancellation changes the durable session state. Subsequent TUS requests are denied by the same RLS check; incomplete multipart chunks may remain for Storage expiry/cleanup, but cannot enter processing or the status rail.
- The UI reports a successful upload as queued for processing, not published. Processing and the separate moderation/rights approval gate must still pass before a clip appears.

The RLS migration and tests are in draft PR #25. The hosted Hot-noodles Supabase project has **not** received this migration, and live TUS traffic against that project has not yet been validated. Treat TUS Location values as secrets: never log, expose in analytics, or persist them in origin-wide localStorage. The current 50 MiB ceiling is not an approved product limit.

## Remaining upload and processing requirements

- Verify TUS behavior against a disposable hosted Supabase Storage project, including real owner JWTs, network interruption, cancellation mid-upload, and final object metadata.
- Complete the isolated worker runtime and its own Storage role/policies separately from the browser upload role.
- Keep originals in private quarantine and serve only a verified rendition through the authenticated same-origin media gateway. Never expose service credentials, signed URLs, or direct bucket paths to the client.
- Automated probing/scanning cannot decide copyright ownership, consent, legality, or all harmful-content categories. Those require separate policy and review workflows.

## Run locally

```sh
npm run fixtures:media
node scripts/process-view-once-fixture.mjs .generated-media-fixtures/portrait-720p-audio.mp4 .view-once-processed
node --test test/view-once-media-processing.test.js
```

The fixtures are synthetic. Outputs remain local test artifacts and must not be uploaded to production Storage or committed.

## Abandoned-upload cleanup — security design, implementation pending

The owner DELETE endpoint is a recovery path, not a janitor: an owner may never return to remove an expired upload. Automatic cleanup must therefore be a separate durable lifecycle and must not reuse the media-processing queue.

The cleanup implementation must preserve these invariants:

1. **Invalidate before deleting.** In one database transaction, select only sessions whose expiry has passed and whose state is one of `created`, `receiving`, or `uploaded`; transition them to `expired` and enqueue cleanup. A concurrent TUS authorization check must then reject further writes. Never enqueue `finalizing`, `finalized`, `processed`, `validated`, or `published` sessions through this path.
2. **Keep cleanup records independent of account/session cascades.** The cleanup record must retain the immutable session ID and exact server-generated staging and cover keys even if an account deletion later cascades through the upload-session table. It must not accept client-supplied keys or arbitrary bucket names.
3. **Use a dedicated worker identity and queue.** The worker must not inherit the media-processing worker's read/write permissions. Claim jobs with `FOR UPDATE SKIP LOCKED`, a random lease token, a bounded lease, heartbeat, retry backoff and a dead-letter state. Every state mutation must be fenced by the current lease token.
4. **Constrain deletion at both layers.** The worker may delete only the exact staging keys captured by the cleanup job, and only under the configured private-media bucket. The Storage authorization path must independently verify the cleanup job is currently leased to the worker. Do not grant broad bucket delete, list, update, or signed-URL permissions.
5. **Make retries idempotent.** Missing objects count as already-cleaned; transient Storage failures retry; permanent failures become visible dead-letter records for operator review. A database success must never be recorded before Storage confirms deletion (or confirms the object is absent).
6. **Separate TUS multipart expiry.** Deleting a completed staging object is not proof that an abandoned/incomplete TUS multipart upload has been purged. The resumable-upload service's own expiry/cleanup behavior must be configured and tested separately.

No janitor queue, worker, role, or Storage policy is implemented by this design note. The current owner-triggered cancellation/expiry cleanup remains the only application cleanup path. Do not apply any hosted migration or Storage policy until the complete local queue/worker/authorization tests pass.

