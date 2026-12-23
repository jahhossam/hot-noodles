# Private Media — Deterministic Fixtures and Authorization Scenarios

**Status:** Prepared specification; not executed  
**Date:** 2026-12-23  
**Related architecture:** [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md)

## 1. Purpose and boundaries

This fixture set defines repeatable synthetic inputs and expected outcomes for the future isolated private-media proof-of-concept and authorization validation.

- All identities, media IDs, timestamps, checksums and entitlement states are synthetic.
- All timestamps are fixed UTC values. Tests must not depend on the machine's current clock.
- No real media bytes, user records, memberships, payment events, object storage or credentials are included.
- A synthetic `active` entitlement is a test fixture state, not evidence of payment or a production entitlement.
- This document does not run tests, create infrastructure, create buckets, change schemas or authorize production access.

The machine-readable fixture manifest is `docs/fixtures/private-media-fixtures.json`.

## 2. Deterministic clock and identities

Use fixed clock `2026-12-23T12:00:00Z`.

| Fixture identity | Role | Notes |
|---|---|---|
| `user_owner_001` | Owner/creator | Owns the View Once clips and Creator Library |
| `user_member_001` | Viewer/member | Has synthetic active entitlement for creator 001 |
| `user_nonmember_001` | Viewer/non-member | No creator entitlement |
| `user_expired_001` | Former member | Entitlement expired before fixed clock |
| `user_suspended_001` | Suspended member | Entitlement record exists but access is suspended |
| `user_other_owner_001` | Different creator | Owns a separate library; cannot grant access to creator 001 |

Never use production user UUIDs or real access tokens in fixtures.

## 3. View Once media fixtures

The canonical clips are:
- `clip_a`: published at 10:00Z, expires at 22:00Z.
- `clip_b`: published at 11:00Z, expires at 23:00Z.
- `clip_c`: published at 11:30Z, expires at 23:30Z.
- `clip_expired`: published the previous day at 23:00Z, expires at 11:00Z.
- `clip_future`: publication time 12:05Z; not yet available at the fixed clock.
- `clip_deleted`: owner removed it before the fixed clock.

This verifies independent expiry: publishing `clip_c` must not change `clip_a` or `clip_b` expiry. At the fixed clock, `clip_expired` is unavailable, `clip_future` is not yet available and `clip_deleted` is unavailable.

The owner may have no more than six active clips. Each clip is at most ten seconds. An attempted seventh active clip and an eleven-second clip must be rejected server-side.

### View Once consumption rules

A clip is consumed only when the server accepts a valid completion event for the active viewer-bound claim. Rendering, preloading, buffering, opening the viewer, partial playback, app backgrounding, network loss or a failed playback request must not consume it.

A claim must be bound to viewer, clip, claim generation and expiry. A stale claim generation must not complete a newer claim. Completion must be idempotent. Concurrent claims for the same viewer/clip must resolve to one authoritative active claim; duplicate completion events must not create extra consumption or side effects.

The exact completion threshold (for example, percentage watched) remains an owner/PoC decision and must not be guessed by an implementation.

## 4. Creator Library fixtures

Use one synthetic creator library:
- Creator: `user_owner_001`.
- Published item: `video_published_001`.
- Draft item: `video_draft_001`.
- Removed item: `video_removed_001`.
- Another creator's item: `video_other_creator_001`.

Entitlement states at the fixed clock:
- `user_member_001`: active for `user_owner_001`.
- `user_nonmember_001`: no entitlement.
- `user_expired_001`: expired.
- `user_suspended_001`: suspended.
- `user_member_001` has no entitlement for `user_other_owner_001`.

Downloads are disabled by default. A separate synthetic scenario may explicitly enable downloads for one item to prove that download permission is checked independently from playback.

## 5. Expected authorization scenario matrix

| ID | Request / state | Expected result |
|---|---|---|
| VO-01 | Owner lists own active clips | Allow owner management view; only unexpired, published clips are playable |
| VO-02 | Member viewer opens an available clip | Allow claim creation if no completed consumption exists |
| VO-03 | Viewer preloads or buffers bytes without completion | Do not consume clip |
| VO-04 | Viewer completes clip under approved completion rule | Mark consumed once; subsequent claim denied |
| VO-05 | Duplicate completion for same claim | Idempotent success/no duplicate side effect |
| VO-06 | Stale claim generation submits completion | Reject |
| VO-07 | Two concurrent claims for same viewer/clip | One authoritative claim; no double consumption |
| VO-08 | Clip expiry reached | Deny new claims and new byte requests |
| VO-09 | New clip published | Existing clip expiry timestamps remain unchanged |
| VO-10 | Seventh active clip attempted | Reject |
| VO-11 | Clip duration exceeds ten seconds | Reject |
| VO-12 | Clip is not yet published | Deny |
| VO-13 | Owner removed clip | Deny new access immediately |
| CL-01 | Active member requests published item from entitled creator | Allow catalogue/playback subject to item state |
| CL-02 | Non-member requests private catalogue metadata | Deny; do not leak titles, thumbnails or counts |
| CL-03 | Expired member requests playback | Deny |
| CL-04 | Suspended member requests playback | Deny |
| CL-05 | Member of creator A requests creator B item | Deny |
| CL-06 | Member requests draft or removed item | Deny |
| CL-07 | Active member requests playback with downloads disabled | Allow playback; deny download |
| CL-08 | Active member requests item with download enabled | Allow only after separate download authorization |
| CL-09 | Membership expires between two Range requests | Deny subsequent Range request; do not trust the earlier request |
| CL-10 | Creator removes item during active session | Deny subsequent requests; document bounded in-flight response behavior |
| GW-01 | Client supplies arbitrary bucket/object path | Reject |
| GW-02 | Client supplies another user's media ID | Deny |
| GW-03 | Request has invalid/missing auth | Deny |
| GW-04 | Range is valid and authorized | Return correct partial response and Content-Range |
| GW-05 | Range is unsatisfiable | Return correct 416 response |
| GW-06 | Repeated Range requests after entitlement revocation | Deny each new request |
| GW-07 | Cache attempts to reuse another viewer's response | Must not serve cross-viewer private bytes |
| GW-08 | Client inspects response/log-visible metadata | No service key, object key, provider secret or reusable URL |

## 6. HTTP Range fixture

Use a synthetic object length of 1,000,000 bytes. The expected byte ranges are:
- `bytes=0-999`: 1,000 bytes, HTTP 206.
- `bytes=1000-1999`: 1,000 bytes, HTTP 206.
- `bytes=999000-`: 1,000 bytes, HTTP 206.
- `bytes=1000000-1000001`: unsatisfiable, HTTP 416.
- Malformed or multi-range requests: behavior must be explicitly defined by the gateway contract; reject safely if unsupported.

For each range request, authorization must be evaluated again. Correct byte-range behavior does not override entitlement, claim, expiry, removal or account restrictions.

## 7. Security assertions

Every future test run must assert:
- No public bucket or permanent public media URL is used.
- No Supabase service-role key or storage credential reaches the browser.
- Client cannot choose arbitrary bucket, object path or provider origin.
- No private media bytes or bearer grants appear in logs, analytics, crash reports or referrers.
- Cache policy prevents shared caching of private responses.
- Creator membership and View Once claims are separate authorization domains.
- A signed-in client cannot access private media merely by knowing an internal UUID.
- New requests are denied after expiry, removal or entitlement revocation.
- Already delivered bytes cannot be recalled; do not assert impossible retroactive erasure.

## 8. Execution order when separately authorized

1. Validate the fixture manifest structurally without connecting to production.
2. Run pure authorization/state-machine tests against an isolated local harness.
3. Run gateway Range tests against synthetic bytes.
4. Only after separate approval, run the isolated Supabase/Android media PoC.
5. Record actual measurements separately; never mark a scenario passed from its expected result alone.

No app-wide test suite is reopened by this fixture preparation. The user's testing postponement remains in force.

## 9. Not included

No payment processing, checkout, membership purchase, payout, wallet, credits, admin badge workflows, notifications, group/chat features or video-feed features. No real media upload, Supabase bucket, database migration, RLS policy, Edge Function, gateway, worker, queue, Telegram resource, paid plan or deployment is created.
