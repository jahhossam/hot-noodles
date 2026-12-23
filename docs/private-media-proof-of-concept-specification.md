> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Private Media — Proof-of-Concept Specification

**Status:** Proposed experiment plan; not authorized to execute  
**Date:** 2026-12-23  
**Scope:** Validate private View Once delivery and private Telegram-origin creator-library delivery before implementation  
**Environment:** Isolated non-production project and infrastructure only  
**Approval:** A separate explicit owner authorization is required before provisioning resources, running the PoC or collecting test data.

## 1. Purpose and decision to be made

This PoC is intended to answer one narrow question:

> Can Hot-noodles deliver short private video reliably on Android mobile networks while enforcing viewer-specific authorization, claim semantics, revocation and origin secrecy at an acceptable operational cost?

It validates the two distinct media paths:

1. **View Once:** Supabase private Storage, with viewer-specific claim state and server authorization.
2. **Creator library:** private Telegram archive/origin, accessed only through a Hot-noodles gateway that checks the creator-specific entitlement and per-video download permission.

The PoC must not combine the two authorization models into one generic "has access" flag. It must not introduce video into the ordinary photo feed.

### Decisions the evidence must support

- Can the browser play and seek protected media using the chosen authenticated transport?
- Does every initial and subsequent byte-range request receive correct authorization?
- Can a claim be completed once, safely resumed after interruption, and fenced against stale devices?
- Does revocation block subsequent requests within the agreed bound?
- Can the gateway retrieve Telegram-origin bytes without exposing Telegram credentials or identifiers?
- What is the measured startup, rebuffer, throughput, concurrency and cost profile?
- Is the simplest viable transport direct authenticated Supabase Storage or a narrowly scoped gateway?

The PoC is not intended to prove that a browser can prevent copying, screenshots or screen recording. It cannot.

## 2. Explicit non-goals

- No production deployment, production schema or production Storage changes.
- No changes to the live React application.
- No public or reusable signed media URLs.
- No real creator content, user uploads or real membership/payment data.
- No checkout, payment provider, payouts, wallet, credits or boost-token functionality.
- No Admin Panel, badges, notifications, feed video or group/chat features.
- No app-wide test run; the previously postponed app-wide testing remains postponed.
- No performance claim based only on a local Wi-Fi test.
- No promise of absolute screenshot/screen-recording prevention.
- No Telegram bot setup or cloud-resource provisioning without separate approval.

## 3. Isolated environment and test assets

### 3.1 Environment separation

Create a disposable non-production environment only after authorization:

- Dedicated Supabase test project or explicitly isolated test environment.
- Dedicated private test bucket for View Once samples; do not reuse or modify the live `private-media` bucket.
- Separate test database tables/schema and test-only identities.
- Dedicated test gateway hostname and credentials.
- Separate private Telegram test channel/archive and test bot credentials.
- Separate queue namespace and worker credentials.
- No production service-role key, Telegram bot token, storage object or user data copied into the PoC.

The test project must have an explicit cleanup and expiry date. Test secrets must be revocable and removed after closeout.

### 3.2 Synthetic media matrix

Generate or use synthetic, non-sensitive test clips with known duration, dimensions, codec and checksum.

| Profile | Duration | Resolution | Purpose |
|---|---:|---|---|
| V1 | 5 seconds | 720p | Small View Once startup and completion |
| V2 | 10 seconds | 1080p | Maximum View Once product duration |
| C1 | 30 seconds | 720p | Creator-library baseline |
| C2 | 2 minutes | 1080p | Longer seek and Range behavior |
| C3 | 5 minutes | 1080p | Sustained delivery and interruption behavior |

Use at least two representative encoded bitrates for each relevant profile. Record actual file size, average bitrate, codec, container and checksum. Do not treat file extension or browser MIME metadata as proof of media format.

### 3.3 Test identities

Create distinct synthetic identities and roles:

- Owner A and Owner B.
- Viewer A and Viewer B.
- Creator A and Creator B.
- Entitled member of Creator A.
- Non-member of Creator A.
- Member of Creator B only.
- Revoked member.
- Unauthenticated client.

Test assets and identities must not correspond to real users.

## 4. Candidate delivery paths to compare

### 4.1 View Once path A — direct authenticated Supabase Storage

- Browser sends the authenticated user's JWT to the private Storage endpoint.
- Storage RLS must authorize the exact clip against the current viewer and valid claim state.
- Every Range request must be independently authorized.
- No public bucket and no reusable signed URL.
- Capture response status, headers, byte count and authorization decision without logging the media bytes or JWT.

### 4.2 View Once path B — narrow Hot-noodles media gateway

- Browser requests an opaque media handle from the gateway.
- Gateway validates the Supabase JWT and server-side claim state.
- Gateway retrieves from private Supabase Storage using server-side credentials.
- Gateway enforces byte-range, response-lifetime, concurrency and no-store policy.
- The client never receives a service-role key or underlying object key.
- The gateway must not accept arbitrary bucket names, object paths or upstream URLs.

Compare A and B on security correctness, startup latency, seek latency, throughput, operational complexity and cost. Do not assume the gateway is safer or faster without evidence.

### 4.3 Creator-library path — Telegram origin through gateway

- Browser requests an opaque library playback handle.
- Gateway validates current membership for the exact creator and video.
- Gateway checks the video is published and not removed.
- Gateway checks playback permission and, separately, download permission.
- Gateway retrieves the bytes through the server-side Telegram adapter.
- Telegram token, channel ID, message/file ID, local path and Telegram file URL never leave the server boundary.
- Gateway supports correct HTTP Range semantics and rechecks authorization for every new Range request.
- The gateway does not expose an arbitrary Telegram proxy endpoint.

### 4.4 Transport comparison

Evaluate progressive MP4 with byte ranges first. Evaluate segmented/HLS delivery only if progressive delivery fails defined startup, seeking, resilience or concurrency gates. Any segmented option must authorize every segment/key request and must not create public or reusable playlist URLs.

## 5. Functional and security test matrix

Every test records: test ID, build/config revision, test identity, device/network, steps, expected result, actual result, evidence reference, severity and pass/fail. Use synthetic media only.

### 5.1 Authentication and object-level authorization

| ID | Scenario | Expected result |
|---|---|---|
| AUTH-01 | Unauthenticated request for a protected object | Denied; no media bytes |
| AUTH-02 | Viewer A requests Viewer B's claim handle | Denied |
| AUTH-03 | Member of Creator B requests Creator A's video | Denied |
| AUTH-04 | Non-member requests private catalogue metadata | Denied; no private title/thumbnail leakage |
| AUTH-05 | Client alters creator ID, clip ID or object handle | Denied; server resolves authoritative ownership |
| AUTH-06 | Expired, malformed or revoked JWT | Denied |
| AUTH-07 | Client submits forged membership or claim flags | Ignored; server derives authority from database state |
| AUTH-08 | Client guesses sequential object identifiers | No unauthorized metadata or bytes |

**Pass gate:** 100% of unauthorized cases denied with zero protected bytes returned. Any cross-user or cross-creator disclosure is an automatic stop.

### 5.2 View Once claim and completion semantics

| ID | Scenario | Expected result |
|---|---|---|
| VO-01 | Rail metadata is rendered but clip not opened | No claim consumed |
| VO-02 | Player metadata/preload/buffer starts but viewer does not complete | Not marked watched |
| VO-03 | Viewer completes the clip | One atomic completion for the current claim generation |
| VO-04 | Same viewer requests a completed clip again | No replay; no media bytes |
| VO-05 | Two devices claim the same viewer/clip concurrently | One valid claim generation; other receives deterministic already-open/conflict result |
| VO-06 | Stale device submits progress after a newer generation exists | Rejected by fencing |
| VO-07 | App closes or network drops mid-play | Claim remains resumable according to lease/checkpoint rules; not consumed |
| VO-08 | Viewer resumes after lease expiry | New generation resumes from server-approved checkpoint |
| VO-09 | Viewer seeks directly to the end | Does not satisfy completion threshold by itself |
| VO-10 | Duplicate completion request is retried | Idempotent; one completion only |
| VO-11 | Clip expires during a viewing session | No new authorization after expiry; bounded in-flight behavior follows the approved policy |
| VO-12 | Owner deletes/unpublishes clip | New claims and subsequent byte requests denied |

The completion threshold and lease durations are still owner decisions. The previously documented 95% threshold is a proposal, not an approved rule. During the PoC, test candidate thresholds (for example, 90%, 95% and near-end completion) and report the behavior; do not silently select a production rule.

**Pass gate:** no clip becomes consumed through render, preload, buffer, failed playback or an uncompleted interruption. Exactly one completion is recorded for a valid completed claim. No stale generation can advance or complete the current claim.

### 5.3 HTTP Range and byte-delivery correctness

| ID | Scenario | Expected result |
|---|---|---|
| RNG-01 | Initial full GET | Correct authorized response and content length |
| RNG-02 | Valid `Range: bytes=0-...` | Correct 206 and Content-Range |
| RNG-03 | Valid middle-of-file range | Exact requested byte interval |
| RNG-04 | Suffix range | Correct suffix bytes and 206 |
| RNG-05 | Unsatisfiable range | Correct 416 and total length where appropriate |
| RNG-06 | Malformed or multiple ranges | Safe, documented behavior; no parser bypass |
| RNG-07 | Range request after claim completion | Denied; no further bytes |
| RNG-08 | Range request after entitlement revocation | Denied according to approved revocation bound |
| RNG-09 | Client changes object handle between ranges | Denied unless independently authorized |
| RNG-10 | Client disconnects during transfer | Upstream transfer aborted promptly; no orphaned stream |
| RNG-11 | Concurrent ranges from same session | Bounded and correctly authorized |
| RNG-12 | Cache or intermediary replay by another identity | No cross-user response reuse |

**Pass gate:** all returned bytes match the requested source byte interval; correct 200/206/416 behavior; no authorization bypass; no cross-user cache leakage. Any protected bytes returned after a request is denied is a security failure.

### 5.4 Revocation, expiry and deletion

- Revoke a test membership while playback is idle; the next request must be denied.
- Revoke during an active stream; record how quickly new ranges stop and how long an already-open response continues.
- Expire a View Once clip; confirm no new claim or new range is accepted.
- Remove a creator-library video; confirm catalogue metadata, thumbnail, playback and download authorization are blocked.
- Delete a test origin object; verify the gateway fails closed and does not serve a stale replica.
- Inspect browser, gateway and intermediary cache headers and behavior.

**Proposed measurement:** target denial of new requests within 5 seconds after the authoritative revocation is committed. This is a PoC target for evaluation, not an already approved product SLA. Record in-flight stream cutoff separately. No design may claim it can erase bytes already delivered to a device.

### 5.5 Telegram origin secrecy

- Inspect browser network requests, response bodies, headers, client logs and error messages.
- Search test logs and telemetry for the test bot token, channel identifier, message/file identifiers, local path and Telegram file URL.
- Attempt to request arbitrary Telegram IDs and arbitrary origin paths through the gateway.
- Simulate Telegram origin timeout, unavailable file, rate limit and malformed response.
- Confirm no error response reveals origin details.

**Pass gate:** zero Telegram credentials or origin identifiers exposed to the browser; gateway cannot be used as an arbitrary proxy; origin errors fail closed with safe client errors.

### 5.6 Upload and processing validation (creator library only)

- Upload a valid synthetic clip.
- Retry upload finalization and worker delivery to test idempotency.
- Submit false MIME type, wrong extension, truncated file, unsupported codec, excessive duration and oversized file.
- Submit a file that changes while upload is in progress if the upload mechanism permits it.
- Crash a worker after each durable stage and restart it.
- Confirm no unvalidated object becomes published.
- Confirm duplicate worker delivery does not create duplicate published videos or Telegram archive records.

**Pass gate:** only server-validated files reach ready/published state; every worker stage is recoverable or reaches an explicit terminal failure; duplicate work is idempotent.

## 6. Android and Uganda mobile-network performance plan

### 6.1 Device matrix

Minimum:
- Samsung Galaxy S21, current supported Android/Chrome versions available at test time.
- One lower-memory Android handset to expose memory and decoder limitations.
- Desktop browser only as a diagnostic comparison, not as the mobile acceptance substitute.

Record exact OS, browser, browser version, device RAM class, battery state and available storage. Test with hardware acceleration in normal user settings.

### 6.2 Network matrix

Use real mobile-network connections in the Uganda pilot target area. Record carrier, approximate test area (not a user's home address), signal type and signal quality. Test at least:

- Stable 4G / strong signal.
- Congested or weaker 4G.
- 3G or deliberately throttled low-bandwidth profile where available.
- Network transition or temporary outage.
- Wi-Fi as a comparison only.

Do not infer nationwide performance from one location or one carrier.

### 6.3 Metrics

Capture for every run:

- DNS, connection and TLS timing.
- Time to first byte.
- Time to first decoded frame / playback start.
- Startup failures.
- Rebuffer count and total rebuffer duration.
- Seek completion latency.
- Playback completion or interruption.
- Bytes transferred versus asset size.
- Gateway and origin throughput.
- CPU, memory and temporary-disk usage on gateway/workers.
- Supabase Storage egress, database load and request counts.
- Telegram-origin transfer latency and failures.
- Queue wait time, job duration and retry count.

### 6.4 Proposed performance gates

These are proposed PoC acceptance targets for owner review, not guarantees or existing SLAs.

| Metric | Proposed target |
|---|---:|
| 10-second View Once 720p startup, stable 4G | p95 ≤ 3 seconds |
| 10-second View Once 1080p startup, stable 4G | p95 ≤ 4 seconds |
| Creator-library 720p startup, stable 4G | p95 ≤ 4 seconds |
| Seek response on a 2-minute 1080p sample, stable 4G | p95 ≤ 2 seconds |
| Playback completion on stable 4G | ≥ 98% of runs |
| Unrecoverable playback failures on stable 4G | ≤ 2% of runs |
| Network interruption recovery | Resume without consuming View Once clip |
| Unauthorized media bytes | 0 bytes |
| Telegram origin secrets exposed to client | 0 |

For weaker mobile networks, do not impose the same startup target. Instead report startup/rebuffer distribution and identify whether a lower-bitrate rendition or segmented transport is required.

Run at least 30 repetitions per primary device/network/profile combination to estimate p50 and p95. This is a directional PoC sample, not statistically conclusive production capacity proof.

## 7. Concurrency and resilience plan

Use synthetic viewers and test media only. Begin with 1, 5, 10 and 25 concurrent playback sessions. Increase only when the prior step is stable and the isolated environment budget permits it.

Test:
- Simultaneous View Once claims for the same clip by different viewers.
- Same viewer claiming on two devices.
- Concurrent Range requests per playback.
- Creator-library playback across multiple entitled members.
- Revocation during concurrent playback.
- Telegram origin outage and recovery.
- Supabase Storage/API transient errors.
- Gateway process restart while streams are active.
- Worker crash, duplicate queue delivery and queue restart.
- Database connection exhaustion and safe back-pressure.
- Queue backlog, dead-letter and manual replay.
- Disk pressure and temporary-file cleanup.

**Pass gate:** no cross-viewer authorization, duplicate completion, duplicate publication or lost durable job state. Under overload, reject or queue work predictably rather than bypassing authorization or exhausting the service.

## 8. Cost measurement and projection

Measure actual bytes and operations rather than extrapolating from nominal file size alone.

For each scenario record:
- Source and rendition storage bytes.
- View Once uploads and full-play deliveries.
- Creator-library archive retrieval and gateway delivery bytes.
- Bytes per completed play including Range retries and seeks.
- Storage operations and request count.
- Supabase cached and uncached egress.
- VPS/managed compute, bandwidth, disk and snapshot charges.
- Telegram host compute, disk and transfer.
- Worker CPU seconds and temporary disk.
- Queue operations and database queries.
- Cross-region traffic where applicable.

Project monthly cost at three workload levels (pilot, 10× pilot and 100× pilot) using measured per-play and per-upload figures. Separate fixed costs from variable costs and state assumptions. Do not present the projection as a quote.

**Cost gate:** the owner must approve a monthly budget and operating model before any production host/provider is selected. If no budget has been set, report the measured cost curves and leave the decision open.

## 9. Observability and evidence requirements

Use structured, privacy-safe event records with:
- PoC run ID.
- Opaque test asset ID.
- Opaque test identity ID.
- Request class and status.
- Byte count and Range status.
- Authorization outcome and reason code.
- Timing measurements.
- Queue job ID and attempt number.
- Gateway/worker build revision.

Never record:
- JWTs, service-role keys, Telegram bot tokens or authorization headers.
- Telegram channel/message/file identifiers in client-visible or general logs.
- Raw media bytes, private replies, real user identifiers or production object paths.
- Private content titles/thumbnails in generic metrics labels.

Evidence package:
- Test matrix with pass/fail and defect severity.
- Raw timing summaries and p50/p95 calculations.
- Sanitized network traces and response headers.
- Authorization and Range decision traces.
- Concurrency and interruption outcomes.
- Cost worksheet and assumptions.
- Known limitations and unresolved risks.
- Cleanup confirmation for the isolated environment.

## 10. Stop conditions

Stop the relevant experiment immediately if:
- Any unauthorized media bytes are returned.
- Any Telegram secret or origin identifier reaches the client.
- A public or reusable protected-media URL is created.
- A cross-user cache response is observed.
- A stale claim generation can complete or continue protected delivery.
- Test infrastructure accidentally points at production data or credentials.
- Costs exceed the separately approved PoC cap.
- The gateway can be used as an arbitrary upstream proxy.
- Logs capture secrets, tokens, private media or real user data.

Preserve only sanitized diagnostic evidence. Revoke test credentials and isolate the affected environment before resuming.

## 11. Decision gates after the PoC

A result is not an automatic implementation approval.

The owner should receive a short decision report with these explicit outcomes:

1. **View Once transport:** direct authenticated Supabase Storage, narrow gateway, or redesign.
2. **Creator-library transport:** progressive Range, segmented streaming, or redesign.
3. **Hosting:** VPS, managed container platform, or another measured option.
4. **Storage:** Supabase private Storage, R2 alternative, or hybrid.
5. **Telegram:** hosted Bot API versus Local Bot API and operational consequences.
6. **Security:** all mandatory authorization and secrecy gates passed or failed.
7. **Performance:** Android/mobile targets passed, missed or revised with evidence.
8. **Cost:** projected pilot and growth costs with explicit assumptions.
9. **Operational readiness:** backups, alerting, patching, incident response, queue recovery and deletion.
10. **Next approval:** explicit authorization for implementation, a further experiment or redesign.

A failed security gate blocks implementation regardless of performance or price. A performance failure may justify a transport/codec/region change, but never weaker authorization.

## 12. Approval boundary

This specification is a plan only. It does not authorize:
- Provisioning or paying for any cloud resource.
- Creating a Supabase project, bucket, schema, policy or function.
- Creating a Telegram bot, channel or Local Bot API server.
- Creating or deploying a gateway, worker, queue, domain or DNS record.
- Uploading media or running the PoC.
- Running the postponed app-wide tests.
- Applying migrations, deploying production code, merging PRs or releasing features.

**Execution requires a separate explicit instruction from the owner after reviewing this specification and any expected resource costs.**
