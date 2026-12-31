# Hot-noodles Private Media — Local Mock

This is an isolated, dependency-free Node.js mock for the private-media architecture. It is not imported by, built into, or connected to the React production app.

## Requirements

- Node.js 22.12+
- No npm packages required

## Run

```sh
cd private-media-local-poc
npm start
```

The mock listens on `http://localhost:4179`.

## Test

Run the isolated HTTP integration suite with Node's built-in test runner:

```sh
cd private-media-local-poc
npm test
```

The suite starts its own local mock process on port 4187 and uses synthetic data only. No external services or credentials are required.

## Generate real synthetic video fixtures

The HTTP mock still uses synthetic bytes and does not decode video. To prepare actual, playable files for a later local FFmpeg/gateway experiment, install FFmpeg with FFprobe and run:

```sh
cd private-media-local-poc
npm run fixtures:media
```

The script writes four files to `.generated-media-fixtures/`:
- 20-second 720p landscape H.264/AAC sample (used for sustained delivery and multi-session seeking checks);
- 4-second 720p portrait H.264/AAC sample;
- 4-second 360p silent H.264 sample;
- deliberately invalid MP4 payload for rejection tests.

It also writes a SHA-256/size/probe manifest. The clips are generated from FFmpeg test patterns and tones; they contain no user footage or copyrighted media. Generated binaries are local test artifacts and must not be committed or uploaded to production Storage. The corpus is for codec/container/probe/thumbnail/transcode experiments only; it does not test real network playback, Supabase, Android devices or authorization.

The provisional Creator Library PoC profile is documented in `docs/creator-library-media-processing-pipeline.md`. These limits are temporary test assumptions, not final product policy.

To run a local FFmpeg normalization smoke test after generating the fixtures:

```sh
npm run fixtures:normalize
```

The normalization script checks source duration, byte size, orientation-aware dimensions and frame rate, transcodes valid fixtures to the provisional H.264/AAC mobile profile, verifies output codec/pixel format/frame rate/size, and confirms the invalid container is rejected. It writes outputs to `.normalized-media-fixtures/`. This is a local FFmpeg smoke test only; it is not the production worker, security sandbox, moderation pipeline or playback gateway.



## Important limitations

- Uses in-memory synthetic byte fixtures only. Returned bytes are **not playable video files**; they model HTTP response and Range behavior.
- Uses an `X-Demo-User` header as a local identity selector. This is fake authentication and must never be copied into production.
- Uses an in-memory fake storage adapter. It does not connect to Supabase, Telegram, any cloud service, or the live Hot-noodles database.
- Restarting the process resets claims, entitlements, upload sessions, assets and fixture state.
- Upload finalization verifies byte count and SHA-256. The subsequent local validation step checks storage-object existence, stored size, stored checksum and declared duration bounds. It does **not** inspect video containers/codecs, verify actual duration, scan content, transcode, generate thumbnails or moderate.
- Newly finalized uploads enter `awaiting_validation`; after local checks they enter `validation_passed`. Only a separate owner publish action makes them deliverable.
- Upload session expiry uses a real 30-minute wall-clock TTL; the fixed mock clock is reserved for media publication and View Once expiry fixtures.
- View Once expiry is evaluated lazily when an owner checks asset status or a viewer requests a clip. Expired assets become `expired` and are denied.
- Owner removal immediately changes the asset to `removed`, revokes active View Once claims and blocks new media requests. Physical object deletion is deliberately deferred to a future cleanup worker.
- The 2 MiB upload cap is a local mock guardrail, not a production media limit.
- This mock cannot prove Supabase Storage performance, real HTTP Range support, Android playback, concurrency under load, or hosted revocation behavior.

## Demo identities

| Header value | Role |
|---|---|
| `owner-1` | Owns the sample View Once clip and creator library |
| `member-1` | Active synthetic member of creator-1 |
| `expired-member-1` | Expired membership for creator-1 |
| `suspended-member-1` | Suspended membership for creator-1 |
| `non-member-1` | No creator membership |
| `owner-2` | Different creator; no access to creator-1 library |
| `moderator-1` | Synthetic platform moderator for the local report workflow |
| `member-load-1` through `member-load-8` | Eight independent active synthetic memberships used for concurrent seeking tests |

Mock control-plane requests use one of these values in `X-Demo-User`; unknown values are denied. New uploads belong to the authenticated demo actor; clients cannot choose an owner or storage key. Creator Library media delivery is deliberately different: native browser GET, HEAD and Range requests authenticate with a path-scoped HttpOnly playback cookie, not a custom header.

## Existing media examples

Get demo status:

```sh
curl http://localhost:4179/health
```

Claim the sample View Once clip:

```sh
curl -X POST -H 'X-Demo-User: member-1' http://localhost:4179/api/view-once/clip-a/claim
```

Read the claimed clip (synthetic bytes):

```sh
curl -H 'X-Demo-User: member-1' -H 'Range: bytes=0-99' -i http://localhost:4179/media/view-once/clip-a
```

Complete the view:

```sh
curl -X POST -H 'X-Demo-User: member-1' http://localhost:4179/api/view-once/clip-a/complete
```

Create a short-lived Creator Library playback session as an active member:

```sh
curl -c /tmp/hn-playback.cookies -X POST -H 'X-Demo-User: member-1' \
  http://localhost:4179/api/creators/owner-1/library/library-video-a/playback-sessions
```

Use the returned `playbackPath` for media delivery (replace the placeholder with the returned path):

```sh
curl -b /tmp/hn-playback.cookies -H 'Range: bytes=0-99' -i \
  http://localhost:4179<playback-path>
```

Renew an active session before its idle deadline (the returned path replaces the old one):

```sh
curl -b /tmp/hn-playback.cookies -c /tmp/hn-playback.cookies -X POST -H 'X-Demo-User: member-1' \
  http://localhost:4179/api/playback-sessions/<session-id>/renew
```

Revoke the current viewer's session when leaving the player or logging out:

```sh
curl -X DELETE -b /tmp/hn-playback.cookies -c /tmp/hn-playback.cookies -H 'X-Demo-User: member-1' \
  http://localhost:4179/api/playback-sessions/<session-id>
```

### Browser-native playback authentication

The mock now issues a random opaque `hn_playback` cookie when a playback session is created. Only its SHA-256 hash is stored with the server-side session. The cookie is `HttpOnly; SameSite=Lax` and scoped to that one asset/session media path; the raw token is never returned in JSON, URLs or browser storage. Native `<video>` requests automatically include the cookie for full GET, HEAD and Range requests, so no custom media-request header is required. Every request still rechecks the session, asset state and current creator membership.

Open the same-origin local browser smoke page after starting the server:

```text
http://localhost:4179/__local/player?actor=member-1
```

It creates the mock session with the demo identity header, then assigns the returned path to a native `<video controls playsinline>` element. The media element itself sends only normal browser media requests with the HttpOnly cookie. This page is a local test harness, not a production player or authentication flow.

Renewal rotates the session ID and cookie, clearing the old path-scoped cookie. Explicit session revocation clears its cookie. Membership suspension/revocation and asset removal invalidate the server-side session immediately even if a browser still holds the cookie. The loopback-only mock omits `Secure` so it can run on local HTTP; production must use HTTPS and `Secure; HttpOnly; SameSite=Lax`, a host-only cookie with no `Domain`, CSRF/Origin checks on session creation and renewal, and a same-origin media route. Never copy the mock `X-Demo-User` identity mechanism into production.

The CI browser smoke test launches branded Google Chrome (not the stripped Playwright Chromium build) because the test MP4 uses H.264/AAC. It verifies metadata decode, playback, a real seek, path-scoped HttpOnly/SameSite cookie attributes, JavaScript inaccessibility of the cookie, and native browser Range delivery at a mobile-sized 390×844 viewport. This is desktop Chrome with mobile viewport/touch emulation, not a physical Android-device certification.

Creator Library playback uses an opaque session bound to one viewer and one video. It has a 10-minute idle timeout and a 60-minute absolute lifetime. Successful authorized media requests refresh only the idle deadline; they never extend the absolute deadline. The session is not a signed storage URL and does not grant download permission.

An interrupted player can resume with a Range request using the same playback path while the session remains active. If it has expired, request a new session; the server checks current membership again. Before the idle timeout, a client may explicitly renew by rotating the session ID; the old playback path is invalidated and the returned new path must be used. Renewal cannot extend beyond the original session's 60-minute absolute lifetime. Every GET, HEAD and Range request rechecks viewer identity, session state, asset publication/removal state and current creator membership.

A viewer can revoke their own session on exit/logout. Creator suspension or membership revocation invalidates that member's active sessions immediately; reinstatement requires a new session. Owner removal invalidates all sessions for that video. Revocation blocks future requests but cannot recall bytes already delivered or buffered by a client.


## Creator library discovery and protected catalogue

Public discovery is limited to the creator profile and the fact that membership is required. It reveals no video titles, descriptions, durations, catalogue counts or thumbnail URLs.

Public overview:
```sh
curl -H 'X-Demo-User: non-member-1' http://localhost:4179/api/creators/owner-1/library
```

Protected catalogue for an active member or the creator:
```sh
curl -H 'X-Demo-User: member-1' http://localhost:4179/api/creators/owner-1/library/catalogue
```

Protected thumbnail (authorization is checked again for every request):
```sh
curl -H 'X-Demo-User: member-1' http://localhost:4179/media/library/library-video-a/thumbnail
```

Non-members, expired members and suspended members are denied the catalogue and thumbnail route. Thumbnail bytes are synthetic placeholders, not real image files.

## Creator-controlled downloads

Downloads are disabled by default on every Creator Library video. The creator can enable or disable downloads independently for each owned video:

```sh
curl -X POST -H 'X-Demo-User: owner-1' -H 'Content-Type: application/json' \
  -d '{"enabled":true}' \
  http://localhost:4179/api/assets/library-video-a/download-permission
```

An entitled member requests a short-lived download authorization:

```sh
curl -X POST -H 'X-Demo-User: member-1' \
  http://localhost:4179/api/creators/owner-1/library/library-video-a/downloads
```

Use the returned `downloadPath` to retrieve the file as an attachment:

```sh
curl -H 'X-Demo-User: member-1' -H 'Range: bytes=0-999' -i \
  http://localhost:4179<download-path>
```

Download authorizations are separate from playback sessions, are bound to one viewer and one video, and expire after five minutes. They cannot be used as playback sessions. Every GET, HEAD or Range request rechecks the authorization, current membership, asset state and the creator's current per-video download setting. Range requests can resume an interrupted download while the grant remains valid. Disabling downloads revokes outstanding grants immediately; creator suspension/revocation and asset removal also invalidate grants. Re-enabling downloads does not revive old grants; the member must request a new one.

A successful response uses `Content-Disposition: attachment`, private no-store caching and byte-range support. This controls the app's download flow; it cannot prevent copying or redistribution after a member has legitimately received the file. The mock uses synthetic non-playable bytes and does not demonstrate a production download experience.

## Creator Library file-backed gateway prototype

The local server can stream an actual normalized MP4 from disk instead of the synthetic in-memory fixture. The server maps the opaque demo asset ID `library-video-a` to one fixed filename; no URL parameter or client-supplied key is used as a filesystem path.

Run the complete local smoke test:

```sh
npm run fixtures:media
npm run fixtures:normalize
npm run gateway:smoke
```

Or start the server manually with `MEDIA_FIXTURE_DIR=.normalized-media-fixtures npm start`. The `/health` response identifies this opt-in mode as `file-fixture-plus-memory-adapter`; it does not reveal the local directory path. In this mode, Creator Library playback and download delivery resolve the opaque sample object key through `FileFixtureStorageAdapter`, which maps only a fixed server-side object-key/filename pair. The media-delivery layer knows only the storage adapter contract (`getObjectMetadata` and `createReadStream`); the adapter uses Node's `createReadStream` with a 64 KiB high-water mark for file fixtures. All upload/staging operations and unmapped demo objects remain in the memory adapter. Node stream piping provides backpressure; request aborts and premature response closure destroy the file stream. Every GET, HEAD and Range request still passes through the existing identity, playback-session, asset-state and current-membership checks before opening the media stream.

The gateway returns `200` for a full GET/HEAD, `206` for a valid single byte range, `416` with `Content-Range: bytes */size` for an unsatisfiable range, and `400` for malformed or multi-range requests. Responses use private/no-store headers. A membership suspension invalidates the session and blocks the next request; it cannot recall bytes already delivered or buffered by the client.

The integration test creates a temporary 256 KiB file to exercise file-backed streaming and Range behavior without FFmpeg. The smoke command above uses the generated, normalized playable MP4. Neither test proves production load behavior, real browser/Android decoding, CDN behavior, storage-provider semantics, or the ability to retract bytes already delivered. The memory adapter remains in place for the other synthetic fixtures.

The extended smoke test additionally:
- throttles a complete 20-second normalized MP4 transfer to 512 KiB/s and compares its SHA-256 with the source fixture;
- streams the complete MP4 concurrently to eight independent entitled members, each capped at 512 KiB/s, and verifies all eight SHA-256 digests;
- creates eight separate playback sessions for eight separate synthetic entitled members;
- performs four non-linear 64 KiB Range reads per session (32 reads total), comparing every response byte-for-byte with the source file;
- records elapsed time for the sustained transfer and seeking batch as local CI observations only.

These checks are regression tests on one GitHub-hosted runner, not a production capacity benchmark or an estimate of supported concurrent users. They do not model variable mobile networks, real browser buffering, multiple gateway instances, Supabase Storage, CDN behavior, or real entitlement database latency.

## Creator Library access audit

The mock records both allowed and denied access decisions for protected Creator Library operations, including:

- Protected catalogue reads.
- Thumbnail GET/HEAD requests.
- Playback-session creation, renewal and revocation.
- Playback GET/HEAD/Range requests.
- Download-permission changes, download authorization issuance and download GET/HEAD/Range requests.

Only the owning creator can read that creator's audit events:

```sh
curl -H 'X-Demo-User: owner-1' \
  'http://localhost:4179/api/creators/owner-1/access-audit?limit=50'
```

The response is newest-first and contains:
- `occurredAt`, `creatorId`, `assetId`, and the validated demo `actorId` (or null for an invalid/anonymous identity).
- `action`, `decision` (`allow` or `deny`), a stable `reasonCode`, and HTTP status.
- Request method and whether a Range header was present.

Use the returned `nextCursor` to fetch older events:

```sh
curl -H 'X-Demo-User: owner-1' \
  'http://localhost:4179/api/creators/owner-1/access-audit?limit=50&before=<next-cursor>'
```

The endpoint accepts a page size from 1 to 100. The mock retains at most 5,000 events in memory, shared by this process; restarting the server clears the audit history. It intentionally does not record IP addresses, user-agent strings, session/grant tokens, storage keys, media bytes, query strings or raw error messages. Audit reads themselves are not recursively logged.

This is a local behavior model, **not a durable or tamper-resistant production audit system**. Production needs a server-written append-only audit store, strict creator-scoped read policies, controlled retention, monitoring and protection against log tampering. Audit records must never be treated as proof that media bytes were not copied after authorized delivery.

## Creator membership lifecycle

Membership is scoped to one creator and is independent of following. Fixtures include active, expired and suspended memberships. Expiry is evaluated against the fixed mock clock; expired and revoked memberships cannot be reinstated. A creator can suspend, reinstate or revoke an existing member relationship. Suspension blocks new playback and download requests immediately and invalidates the member's existing playback sessions; reinstatement restores entitlement only if the membership has not expired or been revoked, and requires a fresh playback session. Revocation is terminal and invalidates existing playback sessions.

Check a member's own membership status:

```sh
curl -H 'X-Demo-User: member-1' http://localhost:4179/api/creators/owner-1/membership
```

Creator-only suspension and reinstatement:

```sh
curl -X POST -H 'X-Demo-User: owner-1' http://localhost:4179/api/creators/owner-1/memberships/member-1/suspend
curl -X POST -H 'X-Demo-User: owner-1' http://localhost:4179/api/creators/owner-1/memberships/member-1/reinstate
```

Creator-only permanent revocation:

```sh
curl -X DELETE -H 'X-Demo-User: owner-1' http://localhost:4179/api/creators/owner-1/memberships/member-1
```

These are mock lifecycle controls, not payment or subscription billing flows. No automatic renewal, payment collection or financial entitlement grant is implemented.

## Upload lifecycle

1. Create a session with product, expected byte count, SHA-256 digest and duration.
2. Upload the raw bytes once using the returned `uploadPath`.
3. Finalize. The server verifies byte count and checksum, then promotes the staged object to an opaque internal key.
4. The resulting asset is registered as `awaiting_validation`; it is not playable or published.
5. The owner calls the validation endpoint. Passing the mock integrity checks moves it to `validation_passed`; a failure moves it to `rejected`. For Creator Library, a separate moderator approval is then required before publication.
6. The owner separately publishes a validated asset. View Once publication starts its independent 12-hour expiry and enforces the six-active-clip owner limit. Creator Library publication has no automatic expiry.

Example (replace the placeholders with a real local file's byte count and SHA-256):

```sh
curl -X POST http://localhost:4179/api/uploads \
  -H 'X-Demo-User: owner-1' -H 'Content-Type: application/json' \
  -d '{"product":"view_once","expectedSize":1234,"expectedSha256":"<64-character-sha256>","durationSeconds":8}'
```

Use the returned `uploadPath` for a single raw-byte PUT:

```sh
curl -X PUT http://localhost:4179/api/uploads/<session-id> \
  -H 'X-Demo-User: owner-1' -H 'Content-Type: application/octet-stream' \
  --data-binary @sample.bin
```

Then finalize:

```sh
curl -X POST -H 'X-Demo-User: owner-1' \
  http://localhost:4179/api/uploads/<session-id>/finalize
```

A checksum mismatch discards staged bytes and rejects the session. Repeated finalization is idempotent. Upload sessions are owner-bound; unknown IDs do not disclose another actor's session.

Validate and publish the resulting asset using its returned `assetId`:

```sh
curl -X POST -H 'X-Demo-User: owner-1' \
  http://localhost:4179/api/assets/<asset-id>/validate

curl -X POST -H 'X-Demo-User: owner-1' \
  http://localhost:4179/api/assets/<asset-id>/publish
```

Only the owning demo identity can validate, publish, inspect or remove its asset. Creator Library publication additionally requires moderator approval. Validation is a local metadata/integrity gate, not a real video safety or codec validation pipeline. The View Once limit is six currently unexpired published clips per owner.

Inspect the asset lifecycle or remove it:

```sh
curl -H 'X-Demo-User: owner-1' http://localhost:4179/api/assets/<asset-id>

curl -X DELETE -H 'X-Demo-User: owner-1' http://localhost:4179/api/assets/<asset-id>
```

Removal is idempotent. It blocks subsequent delivery and revokes active View Once claims immediately; the in-memory object is retained to model deferred storage cleanup.

## Endpoints

- `GET /health`
- `POST /api/uploads`
- `PUT /api/uploads/:sessionId`
- `POST /api/uploads/:sessionId/finalize`
- `POST /api/assets/:assetId/validate`
- `POST /api/assets/:assetId/publish`
- `GET /api/assets/:assetId` (owner-only lifecycle status)
- `GET /api/creators/:creatorId/library` (public creator/library discovery only)
- `GET /api/creators/:creatorId/library/catalogue` (active member or owner only)
- `GET /api/creators/:creatorId/access-audit` (creator-owner only; paginated access decisions)
- `POST /api/creators/:creatorId/library/:assetId/reports` (signed-in user; private report submission)
- `GET /api/reports/:reportId` (reporter-only status)
- `GET /api/moderation/creator-library/pending` (moderator-only pre-publication queue)
- `POST /api/moderation/creator-library/:assetId/review` (moderator-only approval/rejection)
- `GET /api/moderation/reports` (moderator-only queue)
- `GET /api/moderation/reports/:reportId` (moderator-only detail)
- `POST /api/moderation/reports/:reportId/review` (moderator-only review)
- `GET|HEAD /media/library/:assetId/thumbnail` (active member or owner only)
- `POST /api/assets/:assetId/download-permission` (owner-only per-video download toggle)
- `POST /api/creators/:creatorId/library/:assetId/downloads` (active member; issues a five-minute download authorization)
- `GET|HEAD /media/library/:assetId/downloads/:downloadId` (attachment delivery; reauthorizes every request)
- `POST /api/creators/:creatorId/library/:assetId/playback-sessions` (creates a viewer- and asset-bound playback session)
- `POST /api/playback-sessions/:sessionId/renew` (rotates an active session after entitlement recheck)
- `DELETE /api/playback-sessions/:sessionId` (viewer revokes own session)
- `GET|HEAD /media/library/:assetId/sessions/:sessionId` (reauthorizes every request; idle and absolute expiry enforced)
- `GET /api/creators/:creatorId/membership` (member-only status)
- `POST /api/creators/:creatorId/memberships/:memberId/suspend`
- `POST /api/creators/:creatorId/memberships/:memberId/reinstate`
- `DELETE /api/creators/:creatorId/memberships/:memberId`
- `DELETE /api/assets/:assetId` (owner-only removal)
- `POST /api/view-once/:clipId/claim`
- `POST /api/view-once/:clipId/complete`
- `GET|HEAD /media/view-once/:clipId`



## Creator Library media processing

The local PoC now includes a lease-aware processing worker, checksum-verified quarantine download, fail-closed ClamAV screening before FFprobe/FFmpeg, bounded video transcoding, poster generation, output verification and private-media registration. ClamAV, FFprobe and FFmpeg run in a dedicated Docker container for each command. Each container has `--network=none`, a read-only root filesystem, no Linux capabilities, `no-new-privileges`, a dedicated non-root UID/GID, a 32 MiB no-exec temporary filesystem, a read-only mount of the ClamAV signature database, and the verified source mounted read-only. Only that job's output directory is writable. Docker cgroups cap memory at 2 GiB, CPU at 2 cores and process count at 32; CPU time and individual file size are also capped with ulimits. The worker requires an immutable local Docker image ID (`sha256:...`) rather than a mutable image tag.

Build the test image from `scripts/Dockerfile.creator-library-sandbox`. The production runner requires a dedicated Linux worker host, a functioning Docker daemon, a non-root OS account, a populated and regularly updated host ClamAV database (default `/var/lib/clamav`), and `CREATOR_LIBRARY_SANDBOX_IMAGE` set to the immutable image ID. Optional path overrides are `CREATOR_LIBRARY_DOCKER_PATH` and `CREATOR_LIBRARY_CLAMAV_DATABASE_PATH`; `CREATOR_LIBRARY_CLAMSCAN_PATH` may select a binary installed inside the image. The worker host retains network access for scoped Storage/control-plane calls; media-tool containers have no network.

**Remaining production gates:** pin the Dockerfile base image by digest, review the container runtime's seccomp/AppArmor policy, enforce aggregate disk quotas for the host job directory, patch/rebuild the tool image regularly, and complete an independent security review. The canonical media-registration RPC also still needs live end-to-end verification. Do not enable production uploads until those gates are completed. See [`docs/creator-library-media-processing-pipeline.md`](docs/creator-library-media-processing-pipeline.md) for the design and remaining acceptance gates.

## Creator Library pre-publication moderation gate

Creator Library uploads now have two separate gates:

1. The owner uploads and finalizes bytes; the local integrity validation checks object existence, byte size, SHA-256 and declared duration bounds.
2. A successful integrity validation sets `moderationStatus: pending_review`. The asset remains unpublished and unavailable to members.
3. Only the synthetic platform moderator can inspect the pending metadata queue and record an `approved` or `rejected` decision.
4. The creator can publish only after moderator approval. Rejected media cannot be published in this local workflow.

List pending Creator Library items:
```sh
curl -H 'X-Demo-User: moderator-1' http://localhost:4179/api/moderation/creator-library/pending
```

Approve an item:
```sh
curl -X POST -H 'X-Demo-User: moderator-1' -H 'Content-Type: application/json' \
  -d '{"decision":"approved","note":"Reviewed in the local mock."}' \
  http://localhost:4179/api/moderation/creator-library/<asset-id>/review
```

Reject an item:
```sh
curl -X POST -H 'X-Demo-User: moderator-1' -H 'Content-Type: application/json' \
  -d '{"decision":"rejected","note":"Requires further review."}' \
  http://localhost:4179/api/moderation/creator-library/<asset-id>/review
```

The queue exposes only metadata and validation results, not raw media bytes or storage keys. Decisions are one-way in this mock; rejected items cannot be resubmitted or published. A moderator approval is a workflow gate only: **no actual video decoding, malware scanning, rights verification, AI moderation, human media review UI or evidence viewer exists here**. Production requires a real isolated media-inspection pipeline, human review controls, role-based access, immutable decision history, appeals/escalation and secure evidence handling.

## Private Creator Library reports and moderation

A signed-in demo account can submit one open report per Creator Library video. Reports require a category and a 20–2,000 character explanation. Optional evidence references are limited to five internal reference IDs; the mock does not accept or copy media bytes or fetch external URLs.

Supported categories:
- `copyright_or_rights`
- `privacy_or_consent`
- `harmful_or_illegal_content`
- `impersonation_or_fraud`
- `other`

Submit a private report:
```sh
curl -X POST -H 'X-Demo-User: member-1' -H 'Content-Type: application/json' \
  -d '{"category":"copyright_or_rights","explanation":"I believe this video uses material I own without permission."}' \
  http://localhost:4179/api/creators/owner-1/library/library-video-a/reports
```

The reporter can retrieve only their own status:
```sh
curl -H 'X-Demo-User: member-1' http://localhost:4179/api/reports/<report-id>
```

Only the synthetic `moderator-1` identity can access the moderation queue or review reports:
```sh
curl -H 'X-Demo-User: moderator-1' http://localhost:4179/api/moderation/reports
curl -H 'X-Demo-User: moderator-1' -H 'Content-Type: application/json' \
  -d '{"status":"triaged","internalReviewNote":"Evidence requires review."}' \
  http://localhost:4179/api/moderation/reports/<report-id>/review
```

The report lifecycle is `submitted → triaged → actioned/dismissed`. The in-memory mock caps retained reports at 2,000. Removed videos are also hidden from the protected catalogue. An actioned report requires a resolution action: `no_content_change`, `content_removed` or `referred_for_follow_up`. `content_removed` immediately marks the local asset removed and revokes active View Once claims, Creator Library playback sessions and download grants where applicable. Closed reports cannot be changed in this mock.

Privacy boundaries:
- The reported creator has no report-list or report-detail endpoint and cannot see who reported them.
- Reporters can see only their own status and an optional moderator-written reporter message; internal notes and reviewer identity remain private.
- Moderators can view reporter identity and evidence references for investigation.
- This is a synthetic local workflow, not a real trust-and-safety console, legal notice-and-takedown process, appeals process or production moderation system. Production requires real role-based authorization, secure evidence handling, retention controls, abuse/rate controls, auditability and documented escalation/appeal procedures.

## Explicitly not done

Automated tests and isolated CI runtime checks have been run as documented below. No live Hot-noodles Supabase project, production bucket, production table, production policy, migration, Edge Function, gateway, worker, queue, paid service or production resource has been changed.

## PostgreSQL-backed local gateway experiment

The gateway can optionally use the PostgreSQL access repository instead of its default in-memory repository. This remains an isolated local/CI proof of concept; it is not connected to the live Hot-noodles Supabase project and is not a production deployment.

Install the pinned local test driver and prepare a disposable PostgreSQL 17 database:

```sh
cd private-media-local-poc
npm install --no-save pg@8.16.3
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/postgres-local-schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/postgres-local-seed.sql
ACCESS_REPOSITORY=postgres DATABASE_URL="$DATABASE_URL" DATABASE_ROLE=private_media_gateway npm start
```

The schema and seed scripts contain only the local POC's minimal membership and playback-session tables plus synthetic demo identities. They are not Supabase migrations, do not create billing or creator-payment data, and must not be applied to the live project.

When `ACCESS_REPOSITORY=postgres`, the server requires `DATABASE_URL` and `DATABASE_ROLE`, dynamically loads the optional `pg` driver, checks database connectivity at startup, and uses PostgreSQL for membership and playback-session reads/writes. Every repository transaction applies `SET LOCAL ROLE` before touching the tables; this avoids relying on pooled session state and keeps each operation under the configured restricted role. The default remains the dependency-free in-memory adapter. The local gateway does not automatically create or migrate database tables.

Every native media GET, HEAD or Range request now calls the repository's atomic `authorizePlaybackRequest` operation. That operation checks the current creator-scoped membership and session/asset/viewer binding, then advances only the idle expiry in the same database transaction. It does not rely solely on the session's earlier creation-time entitlement check. Membership suspension/revocation updates the membership and revokes matching playback sessions transactionally.

CI runs `scripts/smoke-postgres-gateway.mjs` against a disposable PostgreSQL 17 service. It creates a playback session, restarts the gateway process, proves the same HttpOnly cookie can still retrieve an authenticated byte range from the persisted session, suspends the membership, then verifies that the next media request is denied and the database session is revoked. This is a local integration proof only; it does not prove Supabase schema/RLS compatibility, hosted networking, multi-region behavior, Android playback or production capacity.


## Supabase role and RLS boundary experiment

`scripts/supabase-private-media-schema.sql` is a Supabase-specific reference/test setup, **not a production migration**. It was applied only to the disposable `peopleknow` project to validate the PostgreSQL role model. It creates two UUID-backed tables in the unexposed `private_media` schema, with Auth user foreign keys, forced RLS, and six policies limited to a `NOLOGIN NOBYPASSRLS` role.

The intended production connection shape is:

1. Create the `private_media_gateway` privilege-group role as `NOLOGIN NOINHERIT NOBYPASSRLS`.
2. Provision a separate backend-only login role in the secure deployment process. Give it `NOINHERIT NOBYPASSRLS` and grant it membership in `private_media_gateway`. Set its password outside source control and store its connection string only in the gateway's secret environment.
3. Configure `DATABASE_ROLE=private_media_gateway`. The repository issues `SET LOCAL ROLE private_media_gateway` inside every transaction.
4. Do not connect the gateway as `postgres`, `service_role`, or a role with `BYPASSRLS`. Do not expose the database URL or login credential to the React client.

The role has only `USAGE` on the private schema and `SELECT`, `INSERT`, and `UPDATE` on the two tables. It has no `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER`, or `MAINTAIN` privileges. RLS is enabled and forced; policies permit only the trusted backend role. The Supabase API roles `anon`, `authenticated`, and `service_role` receive neither schema usage nor table grants. The gateway role itself does not have `BYPASSRLS`.

Validation against disposable `peopleknow` confirmed:
- The restricted role can read the synthetic membership, insert a playback session and update membership state under forced RLS.
- An attempted DELETE fails with insufficient privilege.
- `anon`, `authenticated`, and `service_role` have no schema usage or SELECT privilege on these tables.
- The gateway role has `rolbypassrls = false`; both tables have RLS and FORCE RLS enabled.
- The test transaction was rolled back; the schema and role remain as empty test scaffolding, with no synthetic Auth users or media/session rows intended to remain.

The adapter's IDs remain strings at the JavaScript boundary, but the Supabase schema stores user and session identifiers as UUIDs. `asset_id` remains an opaque text identifier until the production asset catalogue and its ownership model are designed. The PostgreSQL 17 CI test also creates a separate `LOGIN NOINHERIT NOBYPASSRLS` role, grants it membership in `private_media_gateway`, and connects the gateway through that login before applying `SET LOCAL ROLE`. Its password is a CI-only fixture. This does not prove production Supabase credential provisioning, a hosted network connection, connection-pool behavior under production load, or production compatibility as a whole.
