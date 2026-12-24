# View Once media processing — isolated proof of concept

**Status:** local/CI technical prototype; not connected to upload finalization, the gateway, or production publishing.

## Product invariants

- View Once source duration is capped at **10 seconds**, enforced from FFprobe's actual stream/container metadata rather than the client declaration.
- View Once remains a separate product from Creator Library. It does not inherit Creator Library duration, membership, download, or moderation rules.
- The current 2 MiB limit in the gateway integration branch is a **temporary PoC transport guardrail**, not a selected production upload policy.
- Do not raise the upload cap until the client upload path, Supabase TUS/resumable flow, storage policy, processing worker resource envelope, and real-device/network measurements are ready together.

## Prototype behavior

`scripts/process-view-once-fixture.mjs` is a standalone, local worker-contract experiment. It:

1. Invokes FFprobe with argument arrays (no shell interpolation) and a bounded process deadline/output.
2. Requires an MP4-family container, exactly one video stream, at most one audio stream, and no other stream types.
3. Enforces the actual ten-second duration and a provisional parser-safety dimension envelope.
4. Transcodes to H.264, yuv420p, at most 1280 × 1280, 30 fps, AAC audio when present, metadata stripped, MP4 fast-start.
5. Decodes the complete output again, generates a poster, and probes the poster.
6. Returns output hashes and sizes. It does not publish, write database state, or grant playback access.

This prototype is intentionally separate from the HTTP request process. Production must run equivalent processing in an isolated, non-root worker with CPU, memory, disk, wall-clock and output-size limits, pinned patched FFmpeg/FFprobe builds, immutable quarantine inputs, idempotent jobs, leases/heartbeats, and fail-closed state transitions. The prototype's Node process timeout is not a substitute for OS/container sandbox limits.

## Upload and storage design still required

- For source files above 6 MB, use Supabase Storage TUS resumable upload; standard uploads are appropriate only for smaller files. The application upload-session state and Storage RLS must enforce per-request expiry/revocation. Do not use non-revocable signed upload URLs for this requirement.
- Enforce a bucket maximum and a separate application product limit; neither limit is finalized here.
- Keep originals in private quarantine and serve only a verified rendition through the authenticated same-origin media gateway. Never expose service credentials, signed URLs, or direct bucket paths to the client.
- The existing 2 MiB whole-body Node upload path buffers the request in memory. It is test-only and must not be scaled by simply increasing the constant.
- Automated probing/scanning cannot decide copyright ownership, consent, legality, or all harmful-content categories. Those require separate policy and review workflows.

## Run locally

```sh
npm run fixtures:media
node scripts/process-view-once-fixture.mjs .generated-media-fixtures/portrait-720p-audio.mp4 .view-once-processed
node --test test/view-once-media-processing.test.js
```

The fixtures are synthetic. Outputs remain local test artifacts and must not be uploaded to production Storage or committed.
