# Private Media Proof-of-Concept — Execution Procedure and Acceptance Criteria

**Status:** Preparation only; not executed  
**Date:** 2026-12-23  
**Architecture:** Supabase private Storage for both View Once and Creator Library  
**Budget constraint:** Current available budget is USD 0. No paid branch, plan, VPS, worker, gateway or third-party resource may be created.

## 1. Purpose

This procedure converts the approved architecture and synthetic fixtures into a controlled, repeatable proof-of-concept (PoC). It determines whether Supabase private Storage plus the proposed authorization and delivery layers can meet Hot-noodles' security and mobile playback requirements.

This document is not authorization to run the PoC. Execution requires a separate explicit owner instruction after the environment, data, cost and cleanup plan are confirmed.

## 2. Non-negotiable execution boundaries

- Never run the PoC against production project data, production users, or the live application buckets.
- Do not reuse the existing image-only `private-media` bucket or public `profile-avatars` bucket.
- Use only a separately isolated project/environment and synthetic identities and media.
- Do not create a paid Supabase branch or enable paid resources while the budget is zero.
- If an isolated environment cannot be obtained without cost or risk to production, stop at preparation; do not improvise by using production.
- Do not run app-wide tests; testing remains postponed. A separately authorized PoC is a narrow media experiment, not a reopening of the full test suite.
- No Telegram bot, channel, archive or Telegram integration.
- No payments, checkout, payouts, wallet, credits or money movement.
- No migrations, bucket changes, policies, Edge Functions, workers, gateway deployment or production changes without separate explicit approval for those actions.
- Capture the exact configuration, software versions, region, device, network conditions and test time for every measured run.

## 3. PoC tracks

### Track A — View Once

Validate:
1. Private upload and object isolation.
2. Viewer-specific claim creation and concurrency handling.
3. No consumption on render, preload, partial playback, buffering, interruption or network loss.
4. Idempotent completion and stale-claim rejection.
5. Independent per-clip 12-hour expiry.
6. Authorization on every protected byte/range request.
7. Removal and expiry blocking new requests.
8. Mobile playback startup, completion and recovery.

### Track B — Creator Library

Validate:
1. Private upload staging and server-confirmed completion.
2. Server-side validation of actual bytes, container, codec, duration and size.
3. Private published-object retrieval.
4. Creator-specific entitlement checks, separate from View Once claims.
5. Reauthorization on every Range request.
6. Playback while entitled; denial after expiry, suspension or removal.
7. Download authorization independent of playback permission.
8. Mobile playback, seeking and network recovery for longer files.

Do not combine the two tracks into a shared authorization rule. Shared identity and provider adapters are acceptable; claims and creator entitlements remain separate.

## 4. Synthetic media corpus

Use synthetic, non-sensitive media with known properties:
- View Once: 5-second, 8-second and 10-second clips; one deliberately over-limit 11-second clip.
- Creator Library: short sample and longer sample suitable for seeking, with known duration, byte size, container and codec.
- Include a deliberately malformed or mismatched metadata sample to confirm server-side inspection does not trust client declarations.
- Record SHA-256 checksums and exact file sizes before upload and after retrieval.
- Use no copyrighted or personal media unless the owner has rights and the PoC specifically requires it.

The exact codec/profile and maximum creator video size remain open until the product requirements and target-device compatibility are agreed. Do not silently select them from a test fixture.

## 5. Test environment and device

Minimum environment record:
- Isolated Supabase project and region.
- Storage bucket configuration and maximum object size.
- Auth configuration and synthetic accounts.
- Delivery path under test: direct authenticated Storage Range or a separately hosted protected gateway.
- Gateway/runtime and worker versions, if present.
- Android phone model, Android version, browser version and screen/network settings.
- Network type, measured download/upload throughput, latency and signal conditions.
- File checksum, byte size, duration, codec/container and playback profile.

Target device for the first mobile run: a representative Android Chrome/PWA handset. The user's Samsung S21 can be used only if the owner separately approves using it and an isolated environment is available. Do not assume the device has been used or that performance has passed.

## 6. Measurement protocol

For each media file and network profile, repeat cold-start and warm-start playback. Record raw observations, not just averages.

| Metric | How to measure | Proposed acceptance target |
|---|---|---|
| Time to first frame | From explicit play action to first rendered frame | p95 ≤ 2.5 seconds on stable 4G test profile |
| Startup success | Successful first frame / valid start attempts | ≥ 99% over a sufficiently large run; report sample size |
| Rebuffering | Total stalled time / playback duration | ≤ 1% on stable 4G profile |
| Seek response | Seek action to resumed frame | p95 ≤ 1.5 seconds for tested seek points |
| Playback completion | Completed valid playback / starts | ≥ 98% on stable 4G profile |
| Range correctness | Status, Content-Range, byte count and checksum | 100% correct for supported single-range requests |
| Authorization | Expected allow/deny for every scenario | 100% match to fixture expectations |
| Revocation | New requests after expiry/revocation/removal | 100% denied |
| Cross-viewer isolation | Attempt access with another synthetic identity | 100% denied |
| Secret leakage | Inspect browser responses, logs and telemetry | Zero service keys, object keys, provider secrets or reusable grants |

These are proposed engineering gates, not measured results or guarantees. The test report must include sample counts and confidence limitations; a small run cannot establish a production-grade 99% reliability claim.

## 7. Network profiles

Use at least:
- Stable Wi-Fi baseline.
- Stable 4G profile with measured throughput and latency.
- Constrained mobile profile with variable latency and packet loss.
- Network interruption and reconnect during playback and seeking.

Record actual network measurements. Do not label a run “4G” without recording the observed conditions. Do not fabricate throttling values if the available device/tooling cannot enforce them.

## 8. Security and authorization gates

Use the complete synthetic scenario set in [Private Media — Deterministic Fixtures and Authorization Scenarios](private-media-deterministic-fixtures-and-authorization-scenarios.md) and `fixtures/private-media-fixtures.json`.

Critical gates:
- No public bucket or reusable public/signed URL.
- No service-role or secret key in the client.
- No arbitrary client-selected bucket, object path or provider URL.
- No access by guessing another user's media ID.
- View Once consumption only after valid completion under the approved completion rule.
- Concurrent claims resolve to one authoritative claim.
- Creator membership is checked for the exact creator on each request.
- Every new Range/segment request is reauthorized.
- Expiry, suspension, removal and entitlement revocation deny subsequent requests.
- Private responses cannot be reused across viewers by a shared cache.
- Logs contain no media bytes, bearer grants, object keys or secrets.

Any critical authorization or secret-exposure failure is an immediate stop condition, regardless of playback performance.

## 9. Cost and capacity record

Before starting, record:
- Current plan and included storage/egress limits.
- Expected synthetic corpus size and upload volume.
- Expected playback bytes transferred per run.
- Number of concurrent viewers and total repetitions.
- Any gateway/worker hosting requirement.
- Any cost estimate or usage warning displayed by the provider.

At USD 0 budget, no paid usage may be initiated. If the PoC requires a paid feature, branch, egress tier, runtime or gateway, stop and report the blocker. Do not silently incur charges or assume free-tier quotas guarantee adequate performance.

The report must calculate actual transferred bytes and estimate monthly cost using measured expected usage and current provider pricing at the time of decision. Recheck official pricing then; do not reuse stale estimates.

## 10. Stop conditions

Stop immediately if:
- The only available environment is production or shares production buckets/data.
- A paid resource or unapproved charge is required.
- A private object is accessible without the intended authorization.
- A secret or reusable private-media URL reaches the client or logs.
- Range requests bypass entitlement or claim checks.
- Cross-viewer cache leakage occurs.
- A test risks modifying real users, posts, media or memberships.
- Cleanup cannot be performed or verified.
- The test setup cannot distinguish an infrastructure failure from an authorization or client defect.

Document the failure and preserve only non-sensitive synthetic measurements.

## 11. Required PoC report

The report must include:
1. Environment and configuration inventory.
2. Device/browser/network details.
3. Exact synthetic files and checksums.
4. Scenario-by-scenario expected and observed outcomes.
5. Startup, seek, rebuffer, completion and Range measurements.
6. Security failures and remediation requirements.
7. Actual bytes transferred and current cost estimate.
8. Limitations and sample size.
9. Recommendation: proceed, revise architecture, or stop.
10. Cleanup confirmation and evidence that no production resources were changed.

No architecture is declared production-ready from this PoC alone.

## 12. Decision gates after preparation

1. **Preparation complete:** this procedure and fixtures are documented.
2. **Execution authorization:** owner explicitly approves the isolated PoC, environment and any permitted cost.
3. **Environment gate:** isolated environment exists and cannot affect production.
4. **Execution gate:** run only the approved media PoC scope.
5. **Review gate:** inspect results and decide whether Supabase is acceptable for both products or whether a provider/delivery change is required.
6. **Implementation gate:** separate approval for schema, buckets, policies, gateway, workers, client integration and deployment.

Current state is Gate 1 only. No PoC has been run.
