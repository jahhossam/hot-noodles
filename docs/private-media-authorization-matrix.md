> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Private Media — Resource Authorization Matrix
> **Current RLS and authorization authority — 2026-12-23:** Use [Private Media — RLS and Authorization Policy Matrix](private-media-rls-authorization-policy-matrix.md) for the Supabase-private-Storage role, grants, RLS, API and Storage policy design, including the latest read-only live-schema findings. The matrix below is retained as earlier product-level authorization context; where it conflicts with the current Supabase architecture or the new policy matrix, the new policy matrix takes precedence. Telegram-specific adapter and origin assumptions below are superseded.


**Status:** Proposed authorization contract; not implemented or production-approved  
**Date:** 2026-12-23  
**Related:** private-media-security-threat-model.md, phase-7-creator-library-architecture-dependency-audit.md, media-infrastructure-decision.md

This matrix translates the private-media threat model into resource-level authorization requirements. It is a design artifact only: no RLS policies, SQL, API endpoints, service roles or production settings are changed by this document.

## 1. Authorization principles

- The server derives the caller identity from a verified Supabase JWT. Never accept a client-supplied viewer ID as authority.
- Ownership, publication state, account restrictions, membership entitlement, View Once claim state and creator download permission are authoritative server-side records.
- RLS protects exposed database rows; the API/gateway must independently enforce authorization before returning sensitive metadata or bytes.
- Every media byte request, including each HTTP Range request or streaming segment, is authorized independently.
- Unknown, stale, conflicting or unavailable authorization state means deny.
- Opaque identifiers reduce enumeration but never replace authorization.
- View Once claims and creator-library entitlements are separate domains.
- Payment/financial implementation is deferred. A future entitlement record must only become active through an approved verification process; this matrix does not define or activate checkout.
- No private creator video appears in Home, Following, Discover or Saved feeds. No groups, shared rooms or chatrooms.

## 2. Role definitions

| Role | Meaning |
|---|---|
| Anonymous visitor | No authenticated Hot-noodles session |
| Authenticated user | Valid signed-in account |
| Resource owner/creator | Authenticated user who owns the profile, status or creator library |
| Eligible library member | Authenticated user with a currently valid entitlement for this specific creator |
| Status viewer | Authenticated user with a valid claim for a specific View Once clip |
| Moderator/operator | Explicitly authorized staff identity with scoped, audited case access |
| Service identity | Narrow server-side API, worker, gateway or Telegram adapter identity; never a browser role |

A user may hold more than one role for different resources. Authorization is evaluated per resource and operation, not by a global client-side role label.

## 3. Resource-by-resource matrix

| Resource | Anonymous visitor | Authenticated non-owner | Owner/creator | Eligible member / status viewer | Moderator / service |
|---|---|---|---|---|---|
| Public profile identity | Read public fields only | Read public fields only | Read/update own allowed fields | Same as authenticated user | Scoped support access only |
| Private profile content | Deny protected content | Follow approved private-account rules; otherwise deny | Read own | Only if independently allowed by profile policy | Scoped, audited access only |
| Creator library public offer | Read only published public offer fields | Read published public offer fields | Read/create/update own draft and published offer fields | Same public offer fields | Moderation access only |
| Creator library catalogue metadata | Deny | Deny | Read/manage own catalogue | Read published item metadata only while entitlement is valid | Case-scoped access |
| Private video thumbnails/posters | Deny | Deny | Read own | Read only for published items with current creator-specific entitlement | Case-scoped access |
| Upload session | Deny | Create only for own library if creator is enabled and quota allows | Create/read/cancel own sessions | Deny | Service validates; operator access audited |
| Upload staging bytes | Deny | Only upload/read own session chunks within scope; no public URL | Same | Deny | Worker/service only; operator access audited |
| Processing job and validation report | Deny | No direct access | Read safe status for own upload; no internal secrets | Deny | Worker/service access; scoped operator diagnostics |
| Private Storage object references and credentials | Deny | Deny | Deny | Deny | Narrow server-side API/gateway/worker roles only; credentials in secret manager |
| Playback session creation | Deny | Deny | Owner preview only if a separate owner-preview policy is approved; otherwise deny | Create for published item after entitlement check | Gateway/API service |
| Playback bytes / each Range request | Deny | Deny | Owner access to own original only through an explicit owner policy; default owner preview not assumed | Allow only while current entitlement, publication, account and session checks pass | Gateway only after policy evaluation |
| Download request | Deny | Deny | Creator may retrieve own original through creator controls | Allow only when current entitlement AND per-video creator download permission are both true | Gateway only after policy evaluation |
| View Once clip metadata | Deny | Read only minimal public owner/cube presence if product rules allow; no private clip metadata | Read/manage own active clips | Read only after viewer eligibility and active claim rules permit | Status service only |
| View Once clip bytes / Range | Deny | Deny without a valid claim | Owner preview/manage only through a separate owner path; do not consume viewer claim | Allow only for the exact active viewer/clip claim and valid generation | Media service only |
| View Once claim / lease | Deny | Create/read only own claim state through controlled RPC/API; cannot choose another viewer | Cannot alter another viewer's claim | Read/update own active claim via validated state transitions | Claim service; privileged recovery audited |
| View Once completion | Deny | Cannot complete another viewer's claim | Cannot complete a viewer's claim | Complete only own active claim generation with valid server-accepted progress | Claim service only |
| Private status reply | Deny | Sender may create/read own sent reply; other viewers deny | Owner may read replies addressed to them and reply; other viewers deny | Sender and status owner only | Scoped moderation access; audited |
| Moderation report/evidence | Deny | Reporter can read limited status of own report; no other reports/evidence | No access to reporter identity or private case evidence by default | Same as authenticated reporter | Assigned moderator only, audited |
| Audit/security events | Deny | Deny | No raw security log access | Deny | Restricted operations/security role |
| Financial/payment records | Deny | No implementation in current phase | No implementation in current phase | No implementation in current phase | Deferred business-systems phase |

**Important:** Rows describing a future owner-preview or private-account exception are deliberately conservative. If the product later wants a different rule, it must be specified explicitly and implemented as a separate authorization path; do not infer owner access from a generic membership rule.

## 4. Required enforcement points

### Database / RLS
- Enable RLS on every exposed table that stores creator library, upload, entitlement, playback, View Once claim or reply data.
- Use auth.uid() only after the request has been authenticated by Supabase; do not accept owner/member IDs as substitutes.
- Use explicit owner predicates for creator mutations and viewer predicates for private viewer state.
- Keep Telegram origin mappings, secrets, internal grants, payment evidence and sensitive moderation evidence in non-exposed schemas or server-only storage.
- Restrict SECURITY DEFINER functions to the minimum required operations, set a safe search path, validate caller identity and arguments, and revoke default PUBLIC execution.
- Do not expose service-role credentials to the client.

### API / control plane
- Validate JWT signature, issuer, audience and expiry.
- Resolve current account status, resource ownership and eligibility from trusted records.
- Return only the minimum fields needed by the current screen.
- Use generic denial responses where detailed errors would reveal private resource existence.
- Apply request limits, idempotency and audit events to sensitive state transitions.
- Never accept client-supplied claims such as is_member, is_owner, is_published, download_allowed or is_completed as authority.

### Media gateway
- Require a short-lived internal grant bound to user, resource, playback/download session and generation.
- Re-check current entitlement, publication/removal state, account restriction and creator download permission on every Range/segment/download request.
- Validate byte ranges and prevent path traversal, arbitrary origin access and cross-resource substitution.
- Keep origin/object fetches server-side; never return storage references or URLs.
- Set private/no-store response behavior and exclude routes from service-worker/shared caching.
- Deny new requests immediately after revocation; apply only a documented, bounded policy to already-open responses.

### Workers and Supabase Storage adapter
- Workers accept jobs only from authenticated server-side queue/control-plane paths and verify creator/upload ownership from the database.
- Worker identities have access only to the staging and processing objects they need.
- Supabase Storage access is server-side through the provider adapter; no client receives bucket keys, object keys or service credentials.
- Idempotent jobs prevent duplicate publishing or deleting the wrong asset.
- Failed or expired upload sessions release quota reservations and trigger staging cleanup.

## 5. State and decision checks by operation

### Creator catalogue read
1. Authenticate user.
2. Resolve requested library and creator.
3. If owner, allow only owner-management fields.
4. Otherwise require current entitlement for that exact creator.
5. Return published catalogue metadata only; deny unpublished, removed or restricted items.

### Member playback
1. Authenticate user.
2. Resolve exact video and creator.
3. Verify video is published and not removed/restricted.
4. Verify current entitlement for that creator.
5. Create a viewer-bound playback session.
6. For every byte/Range request, validate session and re-check entitlement and item state.
7. Deny future requests after expiry, revocation, creator removal, block or account restriction.

### Member download
1. Perform all playback eligibility checks.
2. Additionally verify creator's per-video download permission.
3. Issue only a scoped download session; do not expose Telegram origin.
4. Re-check entitlement and download permission on every subsequent range/retry.
5. Audit the authorization decision without logging media bytes or secrets.

### View Once claim and completion
1. Authenticate user and resolve exact clip.
2. Verify clip is published and unexpired and viewer is eligible under the account/privacy rules.
3. Atomically create or return the viewer's valid claim, fencing concurrent devices.
4. Bind media delivery to the claim generation.
5. Do not consume on metadata, render, buffer or claim alone.
6. Accept completion only for the current claim generation and validated progress sequence.
7. Remove the clip from that viewer's available rail only after authoritative completion or expiry.

### Private reply
1. Authenticate sender.
2. Verify sender is an eligible viewer of the status under product rules.
3. Verify the status owner and sender are not blocked from interacting.
4. Store recipient and sender explicitly; never fan out to other viewers.
5. Permit read access only to sender and status owner.
6. Apply rate limits, deletion and report controls.

## 6. Denial and failure behavior

| Condition | Required behavior |
|---|---|
| Missing, invalid or expired JWT | 401 / sign-in required |
| Authenticated but not entitled | Generic 403 / unavailable |
| Resource does not exist or caller cannot know it exists | Generic not-found response where appropriate |
| Membership or claim state cannot be verified | Fail closed; no media bytes |
| Creator removes or unpublishes a video | Deny new metadata/thumbnail/playback/download requests immediately |
| Membership expires or is revoked | Deny new playback/Range/download requests according to approved entitlement policy |
| View Once claim is stale or fenced by a newer generation | Deny stale request; do not alter current claim |
| Download disabled | Deny even if playback is allowed |
| Storage origin unavailable | Return retryable service error without revealing provider details |
| Worker validation fails | Keep item unpublished; expose safe creator-facing reason |
| Rate or concurrency limit exceeded | Return bounded retry response; do not bypass authorization |
| RLS/API disagree | Deny and emit a safe security event for investigation |

## 7. Required policy decisions still open

This matrix does not settle:
- Exact private-account visibility rules for status viewers.
- Whether a creator may preview their own published library video and whether owner preview is separate from member playback.
- Moderator role model, escalation coverage and evidence retention.
- Membership lifecycle, grace/refund/dispute behavior and provider verification.
- Active-stream cutoff timing after entitlement expiry or removal.
- Exact upload size/duration/codec limits and quota values.
- Whether any catalogue metadata beyond the public offer is visible before membership.

These must be resolved before the affected feature is implemented. Financial policy and money movement remain deferred.

## 8. Change control

- No SQL migrations or RLS policies are applied by this document.
- No API, Edge Function, gateway, Telegram bot, worker or client code is changed.
- No tests or media proof of concept are run.
- Draft PRs remain unmerged; no deployment or production data change is authorized.
- Testing remains postponed until explicitly reopened.

## 9. Next safe engineering step

Create a proposed physical data model and schema dependency map from the authorization matrix: identify each table/entity, primary and foreign keys, state constraints, uniqueness/idempotency rules, indexes, RLS ownership boundary and service-only fields. Keep it provider-neutral where payment decisions are still deferred, and do not create or apply migrations.
