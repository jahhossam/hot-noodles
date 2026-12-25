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
- Provision and validate the isolated worker's database membership and exact-object Storage role/policies against a disposable Supabase project before any hosted deployment.
- Keep originals in private quarantine and serve only a verified rendition through the authenticated same-origin media gateway. Never expose service credentials, signed URLs, or direct bucket paths to the client.
- Automated probing/scanning cannot decide copyright ownership, consent, legality, or all harmful-content categories. Those require separate policy and review workflows.

## Run locally

```sh
npm run fixtures:media
node scripts/process-view-once-fixture.mjs .generated-media-fixtures/portrait-720p-audio.mp4 .view-once-processed
node --test test/view-once-media-processing.test.js
```

The fixtures are synthetic. Outputs remain local test artifacts and must not be uploaded to production Storage or committed.

## Isolated processing worker — code implemented, not deployed

The feature branch now includes an executable worker runner, in addition to the previously tested processing components:

- Start command: `npm run view-once:processing-worker`.
- Runner: `scripts/run-view-once-processing-worker.mjs`.
- It uses a dedicated PostgreSQL login URL (`VIEW_ONCE_PROCESSING_DATABASE_URL`) and assumes only the `private_media_worker` role inside each repository transaction. The login must be explicitly granted membership in that role; do not use a database owner, service-role credential, or broad application login.
- It polls the durable processing queue, claims one job with a lease, heartbeats while processing, and stops after the current job on SIGINT/SIGTERM.
- It downloads the exact finalized quarantine object through the short-lived, exact-object Storage token issuer; verifies source byte count and SHA-256; invokes FFprobe/FFmpeg; fully decodes the output; verifies the poster; uploads deterministic rendition/poster keys with create-only and hash-reconciled retries; then atomically marks the session `processed` and the queue job complete under the current lease fence.
- Worker logs contain normalized error codes and job/session UUIDs only; raw FFmpeg or storage error text and credentials are not logged.
- Required environment: `VIEW_ONCE_PROCESSING_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_STORAGE_BUCKET`, `SUPABASE_STORAGE_WORKER_SUBJECT`, and exactly one of `SUPABASE_STORAGE_WORKER_SIGNING_JWK` (preferred ES256 P-256 private JWK) or `SUPABASE_LEGACY_JWT_SECRET` (legacy HS256 only). Also configure distinct `VIEW_ONCE_QUARANTINE_PREFIX`, `VIEW_ONCE_RENDITION_PREFIX`, and `VIEW_ONCE_POSTER_PREFIX`. Optional controls are `VIEW_ONCE_PROCESSING_WORKER_ID` and `VIEW_ONCE_PROCESSING_POLL_MS`.
- FFmpeg and FFprobe must be installed and pinned to patched builds. The runner checks that both executables are present before connecting.
- Run this process in a separate, non-root container/VM with explicit CPU, memory, disk, process-count and wall-clock limits, no inbound public listener, restricted outbound network access, and an ephemeral encrypted work volume. The Node timeout and file-size limits are defense-in-depth, not an OS sandbox.

This worker performs technical media processing only. It does not inspect consent, copyright ownership, legality, or all harmful-content categories. It does not mark a session `validated`, set a moderator decision, or publish a clip. The publication approval gate remains closed.

The worker code and command have not been run against the hosted Hot-noodles Supabase project. No worker login, role membership, Storage policies, signing key, or production runtime has been provisioned.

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

This is intentionally fail-closed. The isolated technical-processing worker is now implemented in code, but its runtime and Storage role have not been provisioned or run against hosted Supabase. The owner rights-attestation UI and authenticated endpoint are now implemented: the uploader must explicitly confirm rights/required permissions before the first upload byte is sent; the attestation is one-time, bound to the authenticated owner, and timestamped by PostgreSQL. The endpoint is idempotent only while the upload remains in its initial `created` state. The moderator review backend is implemented in staged components: narrowly granted PostgreSQL functions list eligible submissions, return exact processed rendition/poster keys to the trusted gateway, and record one-time decisions; the authenticated gateway exposes a metadata-only queue endpoint. A moderator-only video preview route now rechecks the active reviewer and pending validated session on each request, then proxies byte-range reads through a short-lived exact-object Storage JWT. The Storage token is never returned to the browser; the preview response is private/no-store and supports browser seeking. A completed stream is recorded in a private audit table; the database decision function requires that reviewer to have a completed preview within the preceding 30 minutes. The route is disabled unless `VIEW_ONCE_MODERATION_PREVIEW_ENABLED=true` and the dedicated Storage worker signing configuration is present. The reference role/policies in `private-media-local-poc/sql/view_once_storage_worker.sql` must be reviewed and provisioned separately before enabling this route. The authenticated decision HTTP endpoint is implemented and delegates to the database function, which rejects decisions without a recent completed preview. The React moderator review workspace is implemented at the authenticated `/moderation` route: it loads the metadata-only queue, fetches a private same-origin preview as a no-store blob, and offers optional review notes plus approve/reject actions. Approval is explicitly described as entry to the next validation stage, not publication. Moderator provisioning is now implemented as an operator-only database workflow in migration `20261225180000_view_once_moderator_provisioning_audit.sql`. It deliberately has no public HTTP endpoint and grants no provisioning privileges to `authenticated`, `service_role`, or the gateway. A database operator first verifies the target account's UUID in Supabase Auth, then runs (from the Supabase SQL editor as the database owner):
```sql
SELECT private_media.activate_view_once_moderator(
  '<auth-user-uuid>'::uuid,
  'Reason for granting moderation access'
);

SELECT private_media.deactivate_view_once_moderator(
  '<auth-user-uuid>'::uuid,
  'Reason for removing moderation access'
);
```
The functions require a database-operator session, validate the Auth user and a 5-500 character reason, and return whether the status changed. Repeating activation/deactivation is idempotent. Moderator records cannot be deleted; they must be deactivated. Every activation/deactivation is recorded with moderator UUID, database actor role, reason and database timestamp in a forced-RLS audit table. Audit rows are append-only. Application roles cannot read or mutate either table or execute the provisioning functions. This is a controlled SQL-operator workflow, not yet a graphical Admin Panel; no moderator is automatically appointed by this migration.
 No approval action is exposed until a moderator can inspect the actual processed media through this scoped private preview. Processing only moves a session to `processed` and atomically enqueues a separate technical-validation job. The independent validator runs under the dedicated `private_media_validator` database role, downloads the exact processed rendition and poster, rechecks stored byte sizes and SHA-256 digests, independently probes the MP4/H.264/yuv420p/AAC profile and JPEG poster, and fully decodes both outputs. It records a canonical evidence-manifest digest and can transition only `processed` to `validated` while holding the exact live database lease; a database trigger checks the role, job, lease token, owner attestation and expiry, and makes the validation evidence immutable. This validator does not assess consent, copyright, prohibited content or community rules and does not approve moderation or publish. The validator runner is `scripts/run-view-once-validation-worker.mjs`, started with `npm run view-once:validation-worker`; it requires an isolated runtime, a dedicated database login granted membership in `private_media_validator`, and the private Storage worker configuration. It has not been provisioned or started against hosted Supabase. No View Once upload can be published through the current user-facing flow; publication remains gated on technical validation and independent moderator approval.

The validator runtime requires `VIEW_ONCE_VALIDATION_DATABASE_URL` for a dedicated login granted membership in `private_media_validator`, `SUPABASE_URL`, `SUPABASE_STORAGE_BUCKET`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_STORAGE_WORKER_SUBJECT`, the configured ES256 signing JWK (or the explicitly supported legacy JWT secret), and the three existing View Once Storage prefixes. FFmpeg and FFprobe must be installed in the isolated worker image. The validator does not need a Supabase service-role key. Optional polling configuration is `VIEW_ONCE_VALIDATION_POLL_MS`.

The migrations, worker, client recovery logic, approval-gate schema, and tests are committed to the feature branch only. They have not been applied to hosted Supabase, and the worker has not been provisioned or started there.


### Independent technical validation

Migration `20261225160000_view_once_technical_validation.sql` adds a durable validation queue separate from processing, a dedicated `private_media_validator` role, immutable validation evidence fields and a lease-fenced `processed` → `validated` database transition. Processing completion inserts the validation job in the same transaction that marks the rendition `processed`. The validator re-downloads the deterministic rendition and poster, verifies exact sizes and SHA-256 values against PostgreSQL, checks container/stream/codec/pixel-format/duration/dimensions/frame-rate/audio/poster constraints independently with FFprobe, and runs full FFmpeg decode passes. A canonical evidence manifest digest is stored with a database timestamp. Retry, lease heartbeat, stale lease recovery and dead-letter behavior use PostgreSQL time. This is technical file validation only; it is not moderation, rights verification or publication approval. The validator role is isolated from the gateway, processing worker, cleanup worker and application roles. Its database login and Storage worker configuration must be provisioned separately before use. A subsequent database guard removes table-wide UPDATE from `private_media_gateway` on upload sessions and grants only the lifecycle/attestation columns it needs; moderator decision columns are not writable by the gateway. A separate trigger also requires a recent completed preview record from the active reviewer before any moderation status transition, even if a privileged code path attempts a direct update. The authenticated moderation decision function remains the only application route for approve/reject.

