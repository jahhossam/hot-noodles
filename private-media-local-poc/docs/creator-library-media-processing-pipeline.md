# Creator Library media-processing pipeline

**Status:** design reference updated to reflect the local PoC implementation; not a production deployment.  
**Implemented in the local PoC:** authenticated upload/finalization, durable processing jobs, lease-bound source download with SHA-256 verification, ClamAV fail-closed malware screening, bounded FFprobe/FFmpeg processing, verified MP4/poster output, private Storage registration adapter, worker orchestration and a dedicated runner.  
**Still not production-ready:** Docker isolation is now enforced for ClamAV/FFprobe/FFmpeg with cgroup CPU/memory/process limits, but host aggregate disk quotas, pinned base-image digest, container seccomp/AppArmor policy review and independent security review remain outstanding; the canonical media-registration RPC still needs live end-to-end verification; payment/provisioning, creator editing UI, full rights/moderation operations, deployment and hosted migrations remain outstanding.

## 1. Goals and non-goals

The pipeline converts an untrusted creator upload into a validated, private, playback-ready asset without exposing the original upload or intermediate files. It must fail closed: a processing error, timeout, unknown codec, missing output or incomplete review never makes media publishable.

It is not a promise that automated scanning can determine copyright ownership, consent, legality or every harmful-content category. Automated checks are technical screening. Human moderation and rights workflows remain separate decisions.

The initial playback direction remains one mobile playback profile delivered through the authenticated media gateway with progressive HTTP Range support. Do not introduce HLS/DASH, public URLs, Telegram hosting or a second storage provider as part of this phase. Revisit segmented delivery only if measured playback results require it.

## 2. Product and media profiles

Keep the product rules separate from the transcoder implementation.

| Rule | View Once | Creator Library |
|---|---|---|
| Product purpose | Ephemeral status clip | Member-only creator video |
| Maximum duration | 10 seconds | Provisional PoC profile 900 seconds; local mock's 3,600-second ceiling is only a test guardrail, not product policy |
| Publication | Owner flow after technical validation; separate status rules | Owner publication only after technical validation and required moderation approval |
| Playback | One-time viewer claim/completion rules | Current creator membership plus playback session |
| Download | Never | Off by default; creator-controlled per video |
| Storage | Dedicated private bucket planned | Separate dedicated private bucket planned |

This document defines the Creator Library processing pipeline. Shared worker primitives may later be reused for View Once, but View Once's expiry, claim, completion, capture and no-download rules must not be merged with membership entitlements.

### Provisional Creator Library PoC media profile

To avoid leaving the first technical experiment blocked on arbitrary values, use this **temporary PoC profile** for synthetic/sample media only. It is not a permanent product policy and must be reviewed against actual creator use before production.

| Parameter | Provisional PoC limit |
|---|---:|
| Maximum source duration | 900 seconds (15 minutes) |
| Maximum uploaded source size | 300 MiB |
| Maximum accepted source dimensions | 1920 × 1080 (portrait or landscape) |
| Maximum source frame rate | 60 fps |
| Output video | MP4, H.264/AVC, 8-bit yuv420p, maximum 1280 × 720 landscape or 720 × 1280 portrait |
| Output frame rate | 30 fps constant |
| Target video bitrate | 1.8 Mbps, capped at 2.2 Mbps |
| Output audio | AAC-LC, mono/stereo, 96 kbps target |
| Output container | MP4 with fast-start metadata |
| Maximum verified output size | 220 MiB |

Rules:
- Preserve aspect ratio and orientation; never upscale. Fit within the maximum output canvas and pad only if the chosen player profile requires fixed dimensions.
- Reject unsupported codecs, excessive dimensions/frame rate, multiple unexpected streams and files exceeding either source limit. Do not silently accept a client-declared duration.
- Normalize variable-frame-rate input to the fixed output frame rate. Strip location/device metadata.
- The output-size ceiling is a hard verification gate; if the transcode exceeds it, retry once with a documented lower bitrate profile, then fail closed.
- These settings are intended to establish a first mobile playback baseline, not promise smooth playback on every Ugandan network or device. Measure startup, seeking and rebuffering on real devices before changing the profile.
- View Once remains separately capped at 10 seconds and must not inherit the Creator Library limits or entitlement model.



## 3. Trust boundaries and storage layout

Use private Supabase Storage buckets dedicated to each product. Do not reuse the existing image-only `private-media` bucket. Keep bucket names, object keys, service credentials and provider URLs server-side.

Logical object zones (not public buckets):
- **Quarantine originals:** immutable upload bytes awaiting inspection.
- **Private processed outputs:** transcoded playback rendition(s), not directly addressable by clients.
- **Private thumbnails:** generated poster/thumbnail images.
- **Rejected/retained evidence:** restricted objects subject to a documented retention and appeal policy; do not retain indefinitely by default.

The API issues a short-lived upload session bound to the authenticated creator, intended product, maximum byte count and expiry. The client uploads only to a server-authorized quarantine destination. Finalization closes the upload session and verifies the actual stored object; client-supplied MIME type, filename, extension, duration, dimensions and checksum are hints, never authoritative.

A server-side storage adapter owns all object operations. The browser never receives a service-role key, permanent object URL, public bucket path or reusable signed URL. The media gateway rechecks current entitlement and asset state for every playback request and every Range request. The worker may access quarantine and output objects through a narrowly scoped server identity; it must not expose that access to the client.

## 4. Processing state machine

Recommended asset lifecycle:

`upload_pending → quarantined → queued → probing → scanning → transcoding → output_verification → awaiting_human_review → approved → publishable → published`

Terminal or holding states:
- `rejected`: policy or technical rejection; no publication.
- `quarantined_hold`: suspicious or inconclusive result requiring specialist review.
- `processing_failed`: retryable infrastructure failure; bounded retries before manual intervention.
- `removed`: creator or authorized moderator removed the asset; new access denied immediately.
- `expired`: only applicable to products with expiry, such as View Once.

A Creator Library asset cannot enter `publishable` until every required automated stage passes and the required human moderation decision is approved. The creator's publish action is a separate final transition. A retry must never reset an approval or silently revive a rejected/removed asset.

## 5. Ordered processing stages

### Stage A — upload finalization and quarantine

1. Authenticate the creator and verify ownership of the upload session.
2. Enforce server-side maximum bytes, upload-session expiry and one-time finalization semantics.
3. Verify object existence, actual byte count and server-computed SHA-256.
4. Compare the final object against the upload session's expected size/checksum, but do not trust the client checksum as proof.
5. Move or atomically promote the object into an immutable quarantine key; record the object version/generation where the provider supports it.
6. Enqueue a processing job using a durable outbox or equivalent transactional hand-off so a committed asset cannot be stranded between DB state and queue publication.

Never process an object while the client can still mutate it. Do not accept arbitrary remote URLs as upload sources.

### Supabase Storage upload constraints

The upload design must use Supabase Storage's actual authorization semantics rather than treating an application upload-session expiry as sufficient revocation:

- For video files larger than 6 MB, use the Storage TUS resumable-upload path. Supabase documents a 6 MB TUS chunk size; standard uploads are recommended for files up to 6 MB. Enforce both a bucket-level maximum object size and the application upload-session byte ceiling.
- Prefer a user-JWT-authenticated resumable upload with Storage RLS checked on each upload request. The Storage policy must bind the opaque quarantine object path to the authenticated creator and a server-created upload-session row whose state is still open and whose expiry has not passed. Finalization closes the session. A client must not be able to list, read, overwrite or delete arbitrary quarantine objects.
- A server-side upload-session expiry does not, by itself, invalidate an already issued Storage upload URL. The policy must reject subsequent TUS requests after the application session is closed or expires.
- Do not use a signed upload URL for this flow if immediate per-session revocation is required. Supabase checks signed-upload authorization when the URL is created; policy changes do not revoke that individual URL, and signed upload URLs cannot be individually revoked. Signing-key rotation is global and is not an acceptable per-user revocation mechanism.
- Treat Storage's upload completion signal as an input to finalization, not proof of valid media. The server independently checks the final object, byte count and checksum before changing the asset state.

The TUS upload URL itself is a bearer capability. Keep it out of analytics, logs, support screenshots and application telemetry. Do not expose any service-role or secret key to the browser.

### Stage B — container and stream probing

Run a pinned, patched FFprobe build inside an isolated worker. Parse structured output; do not shell-interpolate filenames or metadata.

Validate:
- recognized container and actual file signature;
- exactly the allowed number/type of streams (reject unexpected executable, subtitle, attachment or data streams unless explicitly supported);
- at least one decodable video stream;
- permitted video/audio codecs, pixel formats, profiles and channel layouts;
- finite, plausible duration and frame-rate values;
- width, height, aspect ratio, frame rate and total pixel-rate bounds;
- rotation/display-matrix metadata and malformed timestamps;
- absence of truncated or structurally invalid streams.

The initial output target should be MP4 with H.264/AVC video and AAC-LC audio, normalized to a documented mobile-compatible profile, with the MP4 index placed for progressive startup (fast-start). Exact resolution, bitrate, frame-rate, audio and byte-size ceilings must be selected from device/network PoC measurements, not guessed here. Reject or normalize unsupported input according to an explicit policy; never silently publish a partially decoded file.

### Stage C — malware and parser-risk screening

**PoC status:** the processing path runs ClamAV against the downloaded, checksum-verified source before invoking FFprobe or FFmpeg. Each tool runs in a dedicated Docker container with `--network=none`, read-only root, dropped capabilities, `no-new-privileges`, a non-root UID/GID, read-only ClamAV signatures and source mounts, and only the per-job output directory writable. Docker cgroups cap memory (2 GiB), CPU (2 cores) and process count (32); ulimits cap CPU time and individual file size. The runner requires an immutable image ID and fails closed if Docker, the image, the source mount or the signature database is unavailable. CI builds the sandbox image and tests that outbound network access is denied. This is not proof that the file is safe, lawful or free of parser exploits. Host aggregate disk quotas, digest-pinned base image, container seccomp/AppArmor review and independent security review remain required.

Treat media parsers and uploaded bytes as hostile:
- run in an ephemeral, non-root, sandboxed worker with no inbound network and no general outbound network;
- read only the specific quarantine object and write only to that job's output prefix;
- apply CPU, memory, wall-clock, disk, process-count and output-size limits;
- use read-only root filesystem, bounded temporary storage and no host mounts;
- pin container image digests and patch FFmpeg/FFprobe and scanner signatures;
- do not execute embedded scripts, attachments or metadata;
- use a malware scanner where operationally justified, while documenting that a clean scan does not prove media is safe or lawful.

A parser crash, scanner timeout, resource-limit breach or ambiguous result moves the job to a held/failed state. It must not pass by default.

### Stage D — transcode and normalize

Transcode to the one approved playback rendition. Normalize orientation, timestamps, codec profile, pixel format, frame rate policy, audio layout and container metadata. Strip unnecessary location/device metadata and arbitrary user metadata from outputs.

Do not upscale low-resolution inputs. Avoid excessive bitrate; cap output dimensions and bitrate according to measured mobile performance. Preserve source bytes in restricted quarantine only as long as policy requires. Store the rendition under a new opaque key; never overwrite the original or a previously approved rendition in place.

For View Once, enforce the 10-second maximum independently at server-side probing and after transcoding. Do not let a client duration declaration bypass actual decoded duration.

### Stage E — output verification

Re-open the produced output with the pinned probe and verify:
- output exists and is non-empty;
- actual byte size is within configured output bounds;
- codec, container, profile, pixel format, dimensions and duration match the target profile;
- streams decode through a bounded verification pass;
- timestamps and duration are sane;
- server-computed SHA-256 is stored;
- the output key belongs to this asset/job and is not shared with another asset.

Only verified outputs can proceed. Failed outputs are deleted or retained in restricted quarantine under the retention policy; they are never served.

### Stage F — thumbnail/poster generation

Generate a default poster from a decoded frame using the same sandbox and resource limits. Validate the generated image by decoding it again, enforce dimensions/byte limits, strip metadata and store it in a private thumbnail zone.

The creator may choose a representative frame from the processed video. The selection must be a server-validated timestamp/frame reference within the approved duration; the server generates the actual image. Do not accept an arbitrary remote image URL or trust an uploaded thumbnail without running the image through its own validation path. Creator Library catalogue metadata and thumbnails remain protected by current membership/owner authorization; no public preview is introduced.

### Stage G — moderation hand-off

After technical processing, create a moderator review item containing only the minimum necessary metadata and a protected review reference. Authorized reviewers need a secure, audited way to view the actual quarantined/processed media through a time-limited, purpose-bound review session. Do not put a storage URL in queue JSON or logs.

The review system must support at least:
- approve;
- reject with a reason category;
- hold/escalate for rights, consent, safety or legal review;
- request more information from the creator without exposing reporter identities;
- immutable decision history with reviewer identity and timestamps;
- creator notification that does not reveal confidential reporter information;
- appeal/re-review policy defined before production launch.

A moderator approval is not a guarantee of copyright ownership or legal compliance. High-risk rights claims and formal legal notices require a separate documented workflow.

### Stage H — publication hand-off

After technical verification and required moderation approval, mark the asset `publishable`. The creator explicitly publishes it. Publication atomically records the approved rendition and thumbnail versions, product/creator ownership, duration, processing profile version and moderation decision reference.

The media gateway serves only the approved rendition. Every request, including HEAD and each Range request, rechecks:
- authenticated viewer;
- creator-scoped active membership (or creator owner access);
- asset is currently published and not removed;
- current moderation/restriction state;
- playback-session validity and asset binding.

Never serve quarantine originals, intermediate outputs or unapproved thumbnails through the playback route.

**Supabase CDN constraint:** private-bucket signed URLs are not an immediate-revocation mechanism. Supabase Smart CDN can cache signed-URL responses, and token expiry/revocation does not itself purge a cached response. Authenticated Storage responses can also be cached according to JWT and browser cache lifetimes. Therefore, do not send Storage signed/authenticated URLs to the client. The client talks only to the application gateway, which reauthorizes each request and returns private, no-store responses. Any origin-side caching is acceptable only behind that gateway and must never become a client-accessible authorization path. Revalidate the current CDN behavior during the PoC because platform behavior can change.


### Runtime boundary: Edge Functions versus worker and gateway

Supabase Edge Functions may handle short, bounded operations such as authenticated upload-session creation/finalization, job enqueueing, status reads and moderation decisions. They are not the media-processing runtime and must not proxy long video responses.

Current hosted Edge Function limits include 256 MB memory, 2 seconds CPU time per worker, a 150-second wall-clock limit on Free (400 seconds on Pro and above), and a 150-second request idle timeout. Those limits, plus the lack of a suitable isolated FFmpeg execution environment, make FFprobe/FFmpeg processing and long-lived byte streaming the wrong workload for Edge Functions. Recheck the live limits before implementation.

The worker and playback gateway are separate deployable roles:
- **Worker:** pulls a leased job, reads only its immutable quarantine source, probes/scans/transcodes in a constrained sandbox, writes only that job's output prefix, verifies output, and commits a compare-and-set result. Network egress is denied by default but must allow only the exact Storage and control-plane endpoints required for the job; an absolute no-network rule would prevent reading/writing remote objects.
- **Playback gateway:** authenticates and authorizes each request, fetches only server-resolved private object references, forwards a single byte range, and streams with backpressure and client-abort propagation. It must not buffer entire videos in memory. It returns correct 200/206/416 semantics and private no-store headers. It is not an Edge Function by default.
- **Control plane:** Postgres stores asset/job state and a durable outbox or equivalent transactional hand-off. Queue delivery is at-least-once; job processing must therefore be idempotent. A lease plus heartbeat and compare-and-set generation/version checks prevent stale workers from publishing after removal or newer processing attempts.

No worker runtime, queue vendor, gateway host or paid resource is selected in this document. Those choices remain blocked on the zero-cost PoC and explicit cost approval.

## 6. Job, retry and concurrency contract

Each processing job has a stable job ID and idempotency key derived from asset ID, immutable source object version/checksum and pipeline version. A duplicate queue delivery must not create duplicate renditions or duplicate moderation cases.

Use explicit leases/heartbeats and bounded retry classes:
- transient storage/queue/network failures: retry with backoff and jitter;
- worker interruption: lease expires; another worker may safely resume from a verified checkpoint;
- invalid media/policy failure: terminal reject or hold, not retry;
- repeated infrastructure failure: dead-letter/manual intervention.

Workers must use compare-and-set state transitions so stale jobs cannot overwrite a newer decision, removed asset or newer pipeline version. A reprocess creates a new processing attempt and new immutable output keys. It does not silently replace a published rendition. If reprocessing is required for a published asset, retain the old approved version until the replacement passes the full pipeline and an explicit atomic switch occurs; removal/revocation still blocks access immediately.

## 7. Operational controls and observability

Record structured events for upload finalization, each stage start/finish, worker version, pipeline version, source/output hashes, byte counts, durations, retry count, terminal state and moderator decision reference.

Do not log media bytes, raw storage credentials, signed URLs, access tokens, full filenames, arbitrary metadata, report contents or unnecessary personal data. Use opaque IDs and redact sensitive values.

Operational dashboards should track:
- queue age and backlog;
- stage duration and failure rate;
- worker CPU/memory/disk pressure;
- transcoding throughput and output/input ratio;
- rejection/hold rates by stable reason code;
- retry/dead-letter counts;
- storage footprint and egress;
- playback startup, Range correctness, seek latency and rebuffering after publication.

Alert on stuck jobs, unusual failure spikes, queue growth, output-size anomalies, secret leakage and any attempt to serve non-published objects.

## 8. Retention, deletion and privacy

Define retention periods before launch for original uploads, rejected media, temporary files, moderation evidence, thumbnails, renditions and audit events. No indefinite quarantine retention by default.

On creator removal, moderator removal, membership-independent content restriction or legal hold:
- deny new playback/download/thumbnail requests immediately;
- revoke active playback sessions and download grants;
- prevent queued jobs from publishing;
- cancel or invalidate in-flight workers using an asset generation/version check;
- schedule object deletion for every original, intermediate, rendition and thumbnail according to legal-hold rules;
- retain only the minimum decision/audit metadata required by policy.

A deletion worker must be idempotent and reconcile database references against private Storage objects. Never claim that deletion can recall bytes already delivered to a viewer.

## 9. Production acceptance gates

Do not implement or deploy this pipeline until all are true:
1. Product owner approves Creator Library duration, upload-size, resolution, bitrate and retention limits.
2. A dedicated isolated environment and cost ceiling are approved; the live Hot-noodles project is not a PoC target.
3. Device/network PoC selects the playback profile and confirms progressive Range delivery is adequate.
4. Worker image, FFmpeg/FFprobe versions, scanner strategy and sandbox limits are pinned and reviewed.
5. State machine, durable queue/outbox, idempotency, cancellation and deletion reconciliation are designed.
6. Review roles, secure review playback, rights/consent escalation, reporter privacy and appeal policy are defined.
7. Authorization tests cover every object path and Range request; worker cannot publish after stale approval or removal.
8. Storage/egress and worker costs are measured and approved.
9. Backup, incident response, retention and data-deletion procedures are documented.

At the current zero-budget stage, this is a design artifact only. Local synthetic mock tests are permitted under the separately reopened testing scope; they do not authorize a Supabase media PoC. Do not create a paid project, branch, bucket, worker, queue, migration or deployment.
