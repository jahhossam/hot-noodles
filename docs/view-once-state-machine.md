# Hot-noodles View Once — Claim, Playback and Completion State Machine

**Status:** Proposed implementation contract; documentation only  
**Parent:** `docs/view-once-architecture.md`  
**Infrastructure decision:** `docs/media-infrastructure-decision.md`  
**Scope:** Server-authoritative one-completion-per-viewer protocol for View Once clips  
**No production changes:** This document does not create tables, policies, RPCs, Storage buckets or Edge Functions.

## 1. Required invariants

1. A viewer may complete a given clip at most once.
2. Opening a cube, loading metadata, loading a cover, claiming a clip or buffering media does not consume the view.
3. A view is consumed only by a successful server-side completion transition.
4. A viewer may resume an interrupted, incomplete session after reconnect or claim-lease expiry, subject to the resume policy below.
5. At most one active playback claim exists for a (clip, viewer) pair.
6. A completed view is permanent for that clip/viewer pair, even if the owner adds more clips later.
7. All expiry and lease decisions use server/database time, never the device clock.
8. Every media request, including each HTTP Range request, must be authorized against the current clip, viewer, claim and expiry state.
9. The client never receives a Storage path that grants access independently of authorization, a service-role key, a reusable signed URL or an origin credential.
10. This is a replay/access policy, not cryptographic proof that a human watched or understood the clip.

## 2. Logical state model

### Clip lifecycle

`uploading → processing → published → expired`

Terminal alternatives: `failed` or `deleted`.

- A clip becomes `published` only after trusted validation and media processing succeed.
- `published_at` is assigned at successful publication.
- `expires_at = published_at + 12 hours` and is immutable.
- Expiry is derived/enforced by server time even if a background cleanup job has not yet marked the row `expired`.
- The owner may delete a clip before expiry; deletion immediately blocks new claims and media requests.

### Viewer/clip lifecycle

`unclaimed → claimed → completed`

An incomplete `claimed` state can return to a resumable `unclaimed` state when its lease expires or is released. A completed state never returns to an available state.

| State | Meaning | Can request media? | Can claim again? |
|---|---|---|---|
| Unclaimed | No active lease and no completed view | No | Yes, if clip is still available |
| Claimed | One active viewer session owns the lease | Yes, while lease and clip are valid | Same session may renew; other sessions must wait or take over after expiry |
| Completed | Viewer reached the completion rule and server committed consumption | No | No |
| Unavailable | Clip expired/deleted or viewer is no longer eligible | No | No |

The physical schema may represent `unclaimed` by the absence of a row, rather than storing an explicit state.

## 3. Logical records and constraints

### `view_once_clips`

- `id`: UUID primary key.
- `owner_id`: owner profile/user reference.
- `status`: uploading, processing, published, failed, expired or deleted.
- `published_at`: server-assigned publication time.
- `expires_at`: immutable server-computed publication time + 12 hours.
- `duration_ms`: trusted decoded duration, at most 10,000.
- `storage_object_path`: private server-side object reference; never exposed as an authorization credential.
- `cover_object_path`: optional private cover reference.
- `created_at`, `updated_at`.

### `view_once_views`

Unique constraint: `(clip_id, viewer_id)`.

- `clip_id`, `viewer_id`.
- `state`: claimed or completed.
- `claim_generation`: monotonically increasing integer used to fence off stale sessions.
- `claim_id_hash`: hash of a high-entropy random claim secret; never store or log the raw secret.
- `claim_expires_at`: short server-side lease expiry.
- `last_progress_sequence`: monotonic idempotency sequence for progress acknowledgements.
- `last_acknowledged_position_ms`: last accepted media position.
- `accumulated_playback_ms`: optional conservative progress estimate, updated only by validated checkpoints.
- `consumed_at`: null until completion.
- `created_at`, `updated_at`.

Do not store a raw device fingerprint. If session binding is required, use an opaque server-side session reference or hash and retain only what is needed for concurrency control.

### Claim secret handling

- Generate a cryptographically random claim secret on the server after the transaction successfully grants the lease.
- Return it only to the authenticated viewer over TLS.
- Store only a keyed hash or cryptographic hash suitable for secret verification.
- Bind it to the viewer, clip, claim generation and lease expiry.
- Never place it in URLs, analytics, application logs, crash reports or persistent local storage.
- A stale claim generation must fail even if an old client still holds a previously valid secret.

## 4. Server operations

All state transitions must be transactional and idempotent. A client-side state update is never authoritative.

### A. `claim_view_once_clip(clip_id)`

Within one transaction:

1. Require an authenticated, non-owner viewer.
2. Load the clip and verify it is published, not deleted, and `expires_at > now()`.
3. Enforce the owner's profile visibility/follow-access rules.
4. Lock or atomically upsert the unique (clip, viewer) view row.
5. If state is completed, return `already_completed`.
6. If another unexpired claim exists, return `already_open` without issuing a second grant.
7. If no claim exists or the previous lease expired, increment `claim_generation`, create a new random claim secret, store its hash, set a short lease, and set state to claimed.
8. Return the claim secret, generation, server expiry and resume checkpoint.

A same-session retry should be idempotent. It must not create a second concurrent claim or reset the viewer's progress.

### B. `acknowledge_view_once_progress(clip_id, generation, sequence, position_ms)`

- Require the active claim secret and matching viewer/clip/generation.
- Reject expired claims, expired/deleted clips and completed views.
- Accept only a strictly newer sequence; duplicate sequence submissions return the prior accepted result.
- Position must be within the decoded clip duration and must not move backwards.
- Apply plausibility checks so a client cannot claim impossible playback advancement in a short wall-clock interval.
- Update the lease heartbeat and last accepted checkpoint atomically.
- Do not mark the view completed from a progress acknowledgement.

The browser is not a trusted playback attestation source. A modified client can simulate events. Server checks reduce accidental and trivial abuse but cannot prove human attention.

### C. `complete_view_once_clip(clip_id, generation)`

Within one transaction:

1. Verify authenticated viewer, current claim secret, active generation and unexpired lease.
2. Recheck that the clip is still published and unexpired.
3. Recheck the accepted progress evidence and completion threshold.
4. Atomically set state to completed and `consumed_at = now()`.
5. Clear the active claim secret/hash and lease.
6. Return the authoritative completed state and updated cube availability.

**Proposed threshold:** at least 95% of the decoded duration, with a final playback acknowledgement. This remains a product parameter to confirm before implementation. Do not count a seek directly to the end as equivalent to watching the clip. Use elapsed-time plausibility and monotonic progress checks, while acknowledging that no web client can prove attention.

### D. `release_view_once_claim(clip_id, generation)`

- Require the active claim secret and matching generation.
- Release only the caller's current lease.
- Preserve accepted progress so a later claim can resume.
- If the client cannot release (crash/offline), lease expiry performs recovery.
- A release never changes the view to completed.

## 5. Interruption, resume and concurrency rules

| Event | Required behavior |
|---|---|
| Metadata/card/cover loaded | No claim and no consumption |
| Claim succeeds, media has not started | Lease exists; no consumption |
| Buffering or network startup failure | No consumption; preserve claim briefly, then allow release/expiry |
| Temporary network loss | Resume from last accepted checkpoint if lease is still valid |
| Lease expires during interruption | A new claim may be acquired; old generation is fenced out; resume from last accepted checkpoint |
| App backgrounds or viewer closes | Pause playback, stop progress acknowledgements, abort outstanding requests and release claim when possible |
| App crashes or device goes offline | Lease expires; no automatic completion |
| User skips/closes before threshold | Not completed; preserve checkpoint |
| User reaches completion threshold | Server completion operation consumes the one view |
| Second device opens while first lease is active | Return already-open; do not issue a second grant |
| Second device opens after lease expiry | It may acquire a new generation and resume |
| Owner deletes clip during playback | Deny further media requests and completion; cleanup media |
| Clip expires during playback | Deny subsequent requests and completion; hide from rail |
| Repeated completion request | Return the already-completed result idempotently; never create another consumption |
| Stale client submits progress after takeover | Reject due to generation mismatch |

A lease should be short enough to avoid locking a viewer out for long after a crash, but long enough to survive normal mobile-network interruptions. Set the initial lease/heartbeat values only after measuring real Android playback and network behavior; do not hard-code arbitrary timing into the product contract.

## 6. Media authorization contract

Before every new media request and every Range request, the authorization layer must verify:

- Supabase user identity is authenticated and matches the view row's viewer.
- The clip remains published and not expired/deleted.
- The view is claimed, not completed.
- The claim secret/hash and generation match the active lease.
- The lease has not expired.
- Owner/profile visibility rules still permit access.

The media origin remains a private Supabase bucket. The object path is an internal lookup key, not a bearer token. No public bucket, public path or signed URL may bypass the claim checks.

Storage RLS may enforce the access rule directly if the request path and range behavior preserve the required authorization context. Otherwise, use a narrowly scoped gateway. Do not weaken the rule merely to make the HTML video element work.

## 7. Supabase security and database implementation notes

- Enable RLS on all exposed tables involved in clips, views and replies.
- Keep direct client writes to claim state, progress, completion, expiry and storage object references denied. Expose only narrow server operations.
- Any privileged `SECURITY DEFINER` function must be justified, placed in a non-exposed schema, explicitly check `auth.uid()`, use a fixed safe `search_path`, and have EXECUTE grants restricted to intended roles. Do not create a broadly callable privileged function in `public`.
- Never expose `service_role` or secret keys in React.
- Keep claim secrets and private object paths out of logs and analytics.
- Use server-side rate limits for claim/progress/release operations.
- Keep expiry enforcement in query/policy logic; cleanup jobs are for physical deletion, not the only access-control mechanism.
- Add indexes for active published clips by owner/expiry and view lookups by (clip_id, viewer_id), after reviewing actual query plans during implementation.

No SQL, migration or live database change is included in this design document.

## 8. Viewer-rail availability rule

For a viewer, an owner's cube appears only when at least one clip satisfies all of the following:

- Clip is published and not expired/deleted.
- Viewer is eligible under profile privacy rules.
- Viewer has not completed that clip.
- Clip is not blocked by an active conflicting claim policy.

After completion, refresh availability from the server. If no eligible, unexpired, unconsumed clips remain, animate the cube away and remove it from that viewer's rail. The owner sees their own management state separately; owner preview does not create a viewer-consumption row.

## 9. Explicit limitations

- Progress signals cannot prove that a human watched the clip.
- A modified client can capture bytes delivered to it.
- Browser/PWA screenshot and screen-recording prevention cannot be guaranteed.
- Revoking a claim prevents future authorized requests but cannot erase bytes already received.
- One-view semantics are enforced by the server's completion record, not by trusting a client-side "seen" flag.

## 10. Approval gates before implementation

- Confirm the proposed 95% completion threshold and resume behavior.
- Complete the Supabase private Storage proof-of-concept for authenticated Range playback, caching, abort/reconnect and revocation.
- Approve claim lease/heartbeat values based on measured mobile behavior.
- Complete threat-model and RLS/RPC review.
- Only then stage schema and server operations in a draft PR. No live migration, deployment, merge or app-wide testing is authorized by this document.
