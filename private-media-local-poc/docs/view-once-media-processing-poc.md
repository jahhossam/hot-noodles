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

## Abandoned-upload cleanup — implementation status

The dedicated abandoned-upload cleanup path is implemented in code and migrations, but is not deployed or running in the hosted project.

### Database lifecycle

- Migration `20261225120000_view_once_upload_cleanup_queue.sql` creates an independent queue with no foreign key to upload sessions or accounts. It retains only the immutable upload-session ID, the fixed private bucket, and exact staging/cover keys copied from the database session.
- Enqueueing selects only expired `created`, `receiving`, and `uploaded` sessions under row locks, transitions them to `expired`, then inserts the cleanup job in the same transaction. Finalizing, finalized, processed, validated, published, and rejected media are not eligible.
- The separate `private_media_cleanup_worker` role has no direct queue-table privileges. It can call only the enqueue, claim, heartbeat, complete, and fail functions.
- Jobs use `FOR UPDATE SKIP LOCKED`, random lease tokens, bounded leases, heartbeats, exponential retry delay, and a dead-letter state. Mutations require the current lease token. Expiry decisions, lease deadlines, retry scheduling, and lease fencing use the PostgreSQL clock rather than worker-supplied timestamps.

### Storage deletion boundary

- Migration `20261225130000_view_once_upload_cleanup_storage.sql` creates a separate `private_media_cleanup_storage_worker` role. It is `NOLOGIN INHERIT NOBYPASSRLS` and follows Supabase Storage's custom-role membership pattern by inheriting `anon` baseline grants. Operation-specific restrictive RLS guards deny its SELECT, INSERT, and UPDATE paths except for the exact object's metadata lookup during DELETE; only a currently leased cleanup job can authorize the matching DELETE. It cannot list objects, download object bytes, upload, or update through Storage.
- Storage RLS permits deletion only for the exact bucket and object key in a currently processing cleanup job, with a matching job ID and lease token in the short-lived JWT. A stale token, another key, an expired lease, or a different role is denied.
- A restrictive SELECT policy permits only the exact object metadata lookup associated with the DELETE operation; it does not permit object downloads.
- The server-side token issuer mints a distinct cleanup role JWT and binds it to the job, lease, bucket, and exact staging key. The HTTP adapter treats missing objects as idempotent success.
- The standalone worker is `scripts/run-view-once-upload-cleanup-worker.mjs`, started with `npm run view-once:cleanup-worker`. It requires a dedicated database login with membership in `private_media_cleanup_worker`, plus the configured Supabase URL, publishable key, private bucket, worker signing key/subject, and the existing View Once storage prefixes. It does not use a service-role key.

### TUS partial-upload expiry boundary

Supabase Storage owns the lifecycle of incomplete TUS uploads. Its resumable-upload documentation states that each TUS upload URL is valid for up to 24 hours and that abandoned partial uploads are removed by automated Storage cleanup. Supabase does not expose a queryable list of active TUS uploads or a manual cleanup trigger. Do not create a second queue that tries to enumerate or delete Storage's internal multipart/chunk records.

The application cleanup worker above has a narrower responsibility: it removes an exact completed staging object (and optional cover object) when an application upload session expires. If a TUS upload never completed into a Storage object, the worker's idempotent object deletion may find nothing; Supabase's native resumable-upload cleanup owns the remaining partial chunks.

The React client now distinguishes an expired saved TUS URL from a temporary failure. A saved URL whose HEAD check returns 404 or 410 is discarded and replaced with a fresh TUS session. Network failures and other HTTP errors preserve the saved URL and surface the failure instead of silently creating duplicate partial uploads. Browser integration tests cover both cases.

### Publication approval gate — implemented as a database boundary

The durable upload session now records two independent requirements before a View Once clip can be published:

- **Owner rights/consent attestation:** recorded against the session owner. The database assigns the timestamp; another account cannot attest on the owner's behalf.
- **Moderator decision:** remains `pending_review` by default. Only an identity provisioned in the owner-managed `private_media.view_once_moderators` allowlist can approve or reject. Reviewer identity and timestamp are immutable audit fields.

Database triggers reject direct clip insertion and session publication unless the session is validated, the owner attestation exists, and an active moderator has approved it. A deferred transaction-commit trigger requires the clip and its upload session to become published atomically. Published rendition metadata cannot be rewritten; only the owner-removal transition is permitted. The gateway repository repeats the gate before publication; the database triggers remain the independent enforcement layer. The moderator allowlist is inaccessible to application roles.

This is intentionally fail-closed. The owner attestation UI, moderator queue/review UI, moderator provisioning process, and complete processing/validation worker are not yet implemented. No View Once upload can be published through the current user-facing flow; the existing route continues to reject direct owner validation. Those are the next implementation steps, not implicit approvals.

The migrations, worker, client recovery logic, approval-gate schema, and tests are committed to the feature branch only. They have not been applied to hosted Supabase, and the worker has not been provisioned or started there.
