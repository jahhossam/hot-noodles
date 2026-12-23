> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Private Media — Zero-Cost PoC Preparation

**Status:** Preparation only; no media experiment executed  
**Date:** 2026-12-23  
**Budget constraint:** USD 0  
**Target:** Prepare the next isolated media experiment without creating paid resources or changing production.

## 1. Current decision

The proposed media architecture must be validated before infrastructure is purchased. The current budget is zero, so the Supabase development branch quoted at **$0.01344/hour** will not be created. No recurring cost is accepted.

This document defines work that can be completed now using existing repository documentation, read-only inspection and synthetic local assets. It does not claim that playback, authorization, revocation, performance or Telegram delivery has been tested.

## 2. Safe work that can proceed at $0

1. Keep the current production Supabase project read-only.
2. Keep the existing private `private-media` bucket unchanged. It is an image-only production bucket and is not a View Once test bucket.
3. Prepare synthetic test clips with known duration, codec, dimensions, bitrate, file size and checksum when a local execution environment is available.
4. Prepare test identities and authorization scenarios on paper; do not create real accounts or database records in production.
5. Prepare request/response expectations for authenticated GET, Range, 206, 416, revocation, expiry and cross-user denial.
6. Prepare an Android measurement worksheet for the Samsung Galaxy S21 and representative Uganda mobile networks.
7. Review current API contracts, threat model, authorization matrix, hosting comparison and PoC acceptance criteria for contradictions.
8. Prepare a cost worksheet that separates fixed monthly costs from per-upload, per-play and egress costs.

## 3. Existing-resource boundaries

### Production Supabase

Permitted during this preparation phase:
- Read-only inspection of schema, migration history, project configuration and existing function metadata.
- Review of existing policies and code where available.

Not permitted:
- Creating or changing buckets, objects, policies, tables, functions, secrets or project settings.
- Uploading synthetic media to production.
- Creating test users, claims or memberships in production.
- Applying migrations or running SQL that changes state.

The existing `private-media` bucket is not to be repurposed for View Once. Its current image-only configuration does not validate video delivery.

### GitHub

Permitted:
- Documentation and PoC harness preparation on a dedicated non-production branch.
- Static review of existing code and API contracts.

Not permitted without separate approval:
- Merging PRs, deploying, changing production configuration or releasing app functionality.
- Starting app-wide tests, which remain postponed.

### Telegram

Permitted:
- Review public Telegram Bot API documentation and define the server-side adapter contract.

Not permitted:
- Creating a bot or channel, adding credentials, provisioning a Bot API server, or sending/archiving media.

## 4. What cannot be proven at $0 with the current setup

The following require an isolated execution environment and must remain explicitly unverified:

- Supabase private video Storage behavior with viewer-specific RLS and authenticated Range requests.
- Atomic claim, completion and revocation behavior under concurrent requests.
- Android playback startup, seek latency, buffering and memory use against the real delivery path.
- Telegram-origin retrieval through a protected gateway.
- Gateway throughput, concurrency, interruption recovery and real bandwidth cost.
- Measured monthly infrastructure cost at pilot and growth traffic levels.

A local mock or static code review can validate request shapes and expected state transitions, but cannot substitute for those end-to-end results.

## 5. Next no-cost preparation deliverables

Before paying for any environment, prepare:

- A deterministic synthetic-media manifest (asset ID, duration, dimensions, codec, bitrate, byte size and SHA-256).
- A test identity/role matrix with expected allow/deny outcomes.
- A Range-request fixture set covering initial, middle, suffix, malformed and unsatisfiable ranges.
- A claim-state transition fixture set covering interruption, resume, completion, duplicate completion, concurrent devices, expiry and revocation.
- A mobile measurement sheet recording device, Android/Chrome version, carrier, network conditions, startup, seek, rebuffer and completion.
- A cleanup checklist and a strict spend cap for any later isolated experiment.

These are preparation artifacts only. No live test data or infrastructure is created.

## 6. Spending gate

When a budget becomes available, do not automatically create a continuously running branch. First obtain a fresh quote and agree on:
- The exact resource and region.
- The hourly and expected total cost.
- The maximum runtime and hard stop/cleanup time.
- Whether the test needs a Supabase branch, a disposable project or a different isolated setup.
- Which separate gateway/Telegram resources are required and what they cost.

Create only the minimum disposable environment required for the approved test. Stop and delete it after evidence collection. No paid resource may be created based on this document alone.

## 7. Current status

- Architecture and API contracts: documented.
- PoC test specification: documented.
- Zero-cost preparation plan: documented.
- Production Supabase: unchanged.
- Paid development branch: not created.
- Telegram bot/channel/server: not created.
- Media PoC: not run.
- App-wide testing: still postponed.
- Payments, payouts, credits and wallet work: deferred to the final business-systems phase.

**Next action:** Prepare the deterministic fixtures and review the PoC request/state matrices without touching production or provisioning infrastructure.
