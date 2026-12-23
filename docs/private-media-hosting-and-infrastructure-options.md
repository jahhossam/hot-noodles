> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Private Media — Hosting and Infrastructure Options

**Status:** Architecture comparison and provisional recommendation; documentation only  
**Date checked:** 2026-12-23  
**Scope:** Supabase control plane, View Once storage/delivery, Telegram creator-library origin, media gateway, workers and queue  
**No production changes:** No provider account, bucket, server, bot, queue, gateway, worker or proof of concept is created by this document.

## 1. Executive recommendation

Do not move the whole application away from Supabase and do not try to make Supabase Edge Functions act as a general-purpose video proxy.

Use a deliberately split architecture:

1. **Supabase remains the application control plane:** Auth, Postgres, RLS, ordinary application data and narrowly scoped authorization/control operations.
2. **View Once starts with the already selected Supabase private Storage direction:** a dedicated private video bucket is a future requirement, not an existing resource. Use authenticated, viewer-authorized access or a narrow gateway only after the delivery behavior is proven. Do not reuse the existing image-only `private-media` bucket as-is.
3. **Creator-library origin remains private Telegram:** the server-side Telegram adapter stores and retrieves creator-library originals/approved renditions. Telegram is not the client-facing delivery path and is not the authorization authority.
4. **A separate gateway and worker runtime handles media operations:** long-lived/range byte delivery, Telegram transfer, media probing/transcoding, and durable background jobs run outside Supabase Edge Functions.
5. **Keep object storage as a future interchangeable adapter:** Cloudflare R2 is a credible alternative or derivative cache/origin if measured Supabase egress, availability or delivery constraints justify it. Do not add it merely to increase the number of providers.

This is the lowest-complexity direction consistent with the agreed product architecture. It is not a final vendor/region selection; latency, playback, Range, revocation, security and real cost must be measured before implementation.

## 2. Workload separation

| Workload | Primary responsibility | Appropriate runtime |
|---|---|---|
| User identity, profiles, entitlements and claim state | Transactional control plane | Supabase Auth + Postgres/RLS |
| View Once clip object storage | Private ephemeral media bytes | Supabase private Storage initially; dedicated bucket after approval |
| Creator-library archive | Private durable origin | Telegram private channel/archive through server-side adapter |
| Media authorization and byte delivery | Authenticate, authorize every request/range, stream and abort | Dedicated long-lived gateway service |
| Upload validation and media processing | Probe actual bytes, validate duration/codec, create derivatives | Dedicated worker process with adequate CPU/RAM/temp disk |
| Durable processing queue | Retries, leases, idempotency and recovery | Durable queue plus database job state |
| Static React app | UI delivery | Existing frontend hosting |
| Metrics and audit | Safe operational signals | Structured logs/metrics with strict secret/media redaction |

A control-plane function should make a fast decision and return a narrow authorization result. It should not hold large media bodies in memory or proxy multi-minute video responses unless the hosting/runtime explicitly supports that workload.

## 3. Option comparison

### Option A — Supabase-centric

**Shape:** Supabase Auth + Postgres + private Storage + Edge Functions; Telegram adapter and processing still require an external worker.

**Advantages**
- Fewest application data systems.
- Existing Auth, RLS, database and Storage are already in use.
- Private Storage supports authenticated access patterns and byte-range delivery.
- Simpler ownership and operational model for a small initial pilot.

**Risks and limits**
- Free tier is not a production media budget: published allowance is 1 GB file storage and 5 GB cached plus 5 GB uncached egress; free projects may pause after a week of inactivity.
- Pro starts at $25/month and includes 100 GB file storage, 250 GB uncached egress and 250 GB cached egress; published overage is $0.0213/GB storage, $0.09/GB uncached egress and $0.03/GB cached egress.
- Egress is shared across services; the whole application competes for quota.
- Edge Functions are not the right default for long-lived video proxying, transcoding or high-throughput streaming.
- A signed URL is not an acceptable substitute for the strict viewer-bound/revocable authorization model already agreed.

**Fit:** Best for the existing app control plane and a controlled View Once storage starting point. Not sufficient alone for the complete Telegram media pipeline and gateway.

### Option B — Supabase + dedicated VPS gateway/workers + Telegram origin

**Shape:** Supabase remains control plane; a separately hosted service runs the media gateway, Telegram adapter, worker processes and durable queue; Telegram remains creator-library origin.

**Advantages**
- Separates video bandwidth and long-lived connections from Edge Function limits.
- Full control over HTTP Range handling, aborts, stream duration, queue workers and media processing.
- One runtime can host the gateway and worker initially, with process/container separation and independent resource limits.
- Telegram secrets and origin references remain server-side.
- Can keep View Once bytes in Supabase Storage while the gateway performs authorization/delivery where required.

**Risks and limits**
- The operator owns patching, TLS, firewall, backups of configuration, monitoring, process supervision, queue durability and incident response.
- A single VPS is a single point of failure unless a recovery/replica plan exists.
- CPU/RAM/disk requirements for transcoding are materially different from simple API traffic.
- Geographic region must be chosen from measured Uganda mobile-network latency and provider availability, not assumptions.
- VPS egress, storage, snapshots and backup charges must be included in the total cost.

**Fit:** Strongest candidate for the initial creator-library gateway and worker architecture if a small pilot can be operated safely. The gateway and workers should be separate processes/containers even if they share one host at first.

### Option C — Supabase + Cloudflare R2 + dedicated gateway/workers + Telegram archive

**Shape:** Supabase control plane; R2 stores selected delivery derivatives or becomes an object-storage origin; Telegram remains an archive/origin only if still useful; gateway/workers run separately.

**Advantages**
- R2 Standard currently publishes no Internet egress charge.
- Published Standard storage rate on the date checked is $0.015/GB-month; Class A operations $4.50/million and Class B $0.36/million.
- Cloudflare announced Standard storage pricing changes for new subscriptions on/after 2027-01-01 to $0.0185/GB-month. This upcoming price must be used for new post-change estimates.
- Potentially predictable delivery storage costs where media egress dominates.
- Can reduce the need to retrieve every playback byte from Telegram.

**Risks and limits**
- R2 is object storage, not the application's authorization system. A protected gateway and per-request entitlement/claim checks are still required.
- Adding R2 creates another provider, credentials, lifecycle and deletion path.
- Telegram archive and R2 delivery copies introduce dual-origin reconciliation, replication and deletion complexity.
- No assumption that R2 alone provides the viewer-bound View Once semantics. Gateway authorization, no-store behavior, cache design and revocation still require proof.
- Operations, request volume, retrieval class and other Cloudflare products may affect the total bill.

**Fit:** A credible later optimization or alternate private object store if measurements show Supabase egress/storage is unsuitable. Not the default first step.

### Option D — Managed app platform for gateway/workers (example: Fly.io)

**Shape:** Supabase control plane and storage; gateway and workers on a managed container/machine platform; Telegram archive unchanged.

**Advantages**
- Easier machine deployment and scaling than manually operating a VPS.
- Compute billed by the second; machine sizes can be increased as workload grows.
- Multiple processes/regions and deployment automation can be easier to manage.

**Risks and limits**
- Bandwidth is separately charged. Fly's published pricing lists Africa/India egress at $0.12/GB; 100 GB of egress at that published rate would be about $12 before compute/storage and other charges.
- Region availability and latency must be checked for the exact service and plan.
- Less predictable than a fixed VPS for a bandwidth-heavy gateway.
- Still requires durable queue design, authorization, observability and worker lifecycle management.

**Fit:** A reasonable operational alternative if managed deployment is more valuable than minimizing media egress cost. Compare the complete monthly workload, not only the smallest machine price.

## 4. Published price snapshot (USD)

Prices below are public list prices observed on 2026-12-23, not quotes or a forecast. Taxes, FX, compute, storage operations, support, backups, minimums and provider changes may alter the final cost.

| Provider/service | Published item | Price/allowance | Relevance |
|---|---|---:|---|
| Supabase Free | File storage | 1 GB included | Development only; not a production media plan |
| Supabase Free | Egress | 5 GB cached + 5 GB uncached | Small pilot can exhaust this quickly |
| Supabase Pro | Base plan | From $25/month | Production control-plane starting point |
| Supabase Pro | File storage | 100 GB included; $0.0213/GB over | View Once/private media storage |
| Supabase Pro | Egress | 250 GB cached + 250 GB uncached; overage $0.03/$0.09 per GB | Media delivery cost |
| Cloudflare R2 Standard | Storage | $0.015/GB-month currently; $0.0185 for new subscriptions from 2027-01-01 | Potential derivative/object storage |
| Cloudflare R2 Standard | Internet egress | No charge | Useful for egress-heavy media, subject to gateway design |
| Fly.io | Shared CPU 1x / 256 MB | $2.19/month compute reference | Small API process only; not a transcoding recommendation |
| Fly.io | Africa/India egress | $0.12/GB | Can become material for video delivery |
| Hetzner Singapore Cloud | Included outbound traffic | Plan-dependent 0.5–5 TB/month; overage $8.49/TB | VPS candidate; region latency and full server pricing still need verification |
| Telegram hosted Bot API | File download/upload | 20 MB download / 50 MB upload | Too restrictive for general creator video pipeline |
| Telegram Local Bot API | File download/upload | Unlimited download / up to 2,000 MB upload | Supports private server-side archive workflow, but requires self-hosting and secure operation |

### Illustrative cost arithmetic

- Supabase Pro uncached overage for 100 GB above included quota: 100 × $0.09 = **$9**.
- Supabase Pro cached overage for 100 GB above included quota: 100 × $0.03 = **$3**.
- R2 Standard storage for 100 GB: **$1.50/month** at the rate published on 2026-12-23; **$1.85/month** for a new subscription from 2027-01-01, before operations and other services.
- Fly Africa/India egress for 100 GB: 100 × $0.12 = **$12**, before compute/storage.
- Hetzner outbound allowance depends on the selected plan; the headline 0.5–5 TB range is not a promise that a particular low-cost instance includes 5 TB.

These examples are not total cost of ownership. A real model needs measured average source size, processed rendition size, monthly uploads, clip/video plays, bytes delivered per play, cacheability, Range request count, retries, concurrency, worker CPU time, staging retention and backups.

## 5. Telegram origin decision

Keep the selected split:

- Creator-library Telegram channel/archive is private and controlled by a server-side bot.
- The local Bot API server is the relevant option if files exceed hosted Bot API limits or need server-side local file access.
- Standard hosted Bot API currently documents a 20 MB download cap and 50 MB upload cap. Local Bot API documents unlimited downloads and uploads up to 2,000 MB.
- The local Bot API server itself is not the Hot-noodles media gateway. It does not perform Hot-noodles membership authorization, View Once claims, download-permission checks, per-viewer revocation or app-specific HTTP Range policy.
- The Telegram adapter stores internal origin mappings in a server-only data boundary. Never send bot token, channel ID, file ID, local file path or Telegram download URL to React clients.
- The gateway fetches from Telegram only after Hot-noodles authorization. It must not become an arbitrary Telegram proxy.

The Bot API hosting mode, host region, disk/cache policy and transfer strategy remain open until a separately authorized media PoC.

## 6. Provisional deployment topology

A sensible target topology to validate later:

```text
React / Android browser
       |
       | Supabase Auth JWT
       v
Supabase control plane
(Auth + Postgres + RLS)
       |
       | short-lived internal authorization result
       v
Hot-noodles media gateway
       |                    |
       | View Once           | Creator library
       v                    v
Supabase private        Telegram private
Storage adapter         origin adapter
                            |
                            v
                    server-only origin map

Durable queue ---> Media workers
                     | validation
                     | transcode / thumbnails
                     | Telegram transfer
                     | cleanup / retries
                     v
                 Private staging
```

Key separation:
- View Once and creator-library authorization remain separate.
- The gateway performs a fresh authorization check for each new Range/segment request.
- The gateway does not trust a client membership flag or a client-supplied origin.
- Workers do not make publication or entitlement decisions from queue payloads alone; they re-read authoritative database state and enforce fencing.
- Media staging is temporary and private. Retention and deletion must be explicit.
- The database is the state authority; the queue is at-least-once delivery.

## 7. Uganda pilot and region selection

The initial product launch is Uganda-only, but this does not prove which cloud region gives the best playback experience. A geographically close region is not automatically the lowest-latency route for every Ugandan mobile carrier.

Before choosing a host:
- Measure from real Android devices and mobile networks in the intended pilot area.
- Compare at least two candidate regions and record DNS, TLS, first-byte, startup, seeking and sustained throughput.
- Measure upload and Telegram-origin transfer separately from viewer playback.
- Include cross-provider traffic and egress charges in the estimate.
- Prefer stable sustained throughput and predictable operations over a single best ping result.
- Keep Supabase project region and gateway region as an explicit topology decision; avoid unnecessary cross-region database round trips in every media range request.

A Singapore VPS is one candidate surfaced by provider availability, not a region recommendation. A managed platform's Africa egress rate is a pricing signal, not proof of poor latency.

## 8. Provisional recommendation by phase

| Phase | Recommended direction | Why |
|---|---|---|
| Current development | Keep Supabase Free for existing app development; do not move current data | Avoid infrastructure churn before workload evidence |
| Controlled pilot planning | Price Supabase Pro for production control-plane reliability; keep media costs separately modelled | Free project pause and low media allowances are unsuitable as a production assumption |
| View Once | Dedicated Supabase private Storage bucket and viewer-bound authorization design; gateway only if direct authenticated Range behavior fails | Preserves the selected architecture and minimizes extra providers |
| Creator library | Private Telegram archive plus dedicated gateway/worker runtime | Keeps origin private and supports a separate delivery/authorization layer |
| Scale/cost optimization | Compare Supabase Storage against R2 using measured bytes and requests | Avoid premature dual-provider complexity |
| Media processing | Dedicated worker runtime; never Edge Functions as the transcoding tier | CPU, memory, temp storage and long-running job needs |

**Provisional preferred topology:** Supabase control plane + Supabase private Storage for View Once + Telegram private origin for creator library + one separately operated gateway/worker service with durable queue. Keep R2 as a measured optimization option, not a default extra dependency.

## 9. Cost model inputs still required

Do not guess these values. Capture them during the future, separately authorized PoC or pilot:

- Typical and 95th-percentile View Once clip size.
- Typical and 95th-percentile creator-library source and playback rendition size.
- Number of active status owners, clips per owner and viewer completions.
- Creator-library videos per creator and member plays per month.
- Average bytes delivered per play including seeks/retries.
- Monthly upload, staging and archive volume.
- Number and size of Range/segment requests per playback.
- Peak concurrent viewers and active uploads.
- Media worker CPU time, memory, temporary disk and derivative ratio.
- Retention, backup and deletion lag.
- Gateway request/egress and origin-transfer traffic.
- Cross-region Supabase database calls and provider transfer costs.

A spreadsheet-style cost model should be built from these measurements before the owner commits to a production host or budget.

## 10. Security and operational gates

Before implementation:
- Threat model and authorization matrix remain mandatory.
- Choose one canonical authority for each media object and document replicas.
- No public media bucket or reusable signed URL for protected media.
- Per-request Range/segment authorization, bounded response lifetime and revocation behavior.
- Private/no-store caching unless a separately reviewed cache design proves isolation and invalidation.
- Server-side secrets only; separate credentials for Supabase, Telegram, gateway and workers.
- TLS, firewall, least-privilege service identities, patching and secret rotation.
- Durable queue with idempotency, leases, fencing, retries, dead-letter and manual recovery.
- Monitoring must not log media bytes, Telegram identifiers, tokens, private paths or reply content.
- Backup/restore, host loss, worker crash and origin outage recovery documented.
- Data deletion must account for staging, Telegram origin, derivatives, replicas and backups.
- Provider data processing, acceptable-use terms and Uganda-specific privacy/legal review before public launch.

## 11. Explicit exclusions and approval gates

This document does not authorize:
- Creating or upgrading a Supabase project/plan.
- Creating Storage buckets or changing existing bucket policies.
- Creating Cloudflare R2 buckets or accounts.
- Renting a VPS or managed compute instance.
- Setting up Telegram bots or a Local Bot API server.
- Creating queues, workers, gateways, domains or DNS records.
- Running a media proof of concept or any tests.
- Applying SQL migrations, changing RLS, deploying Edge Functions, merging PRs or releasing production code.
- Payments, payouts, wallets, credits or boost-token systems.

The next implementation decision must be made only after the owner reviews the cost/region trade-offs and explicitly authorizes a separate media PoC. General app testing remains postponed.
