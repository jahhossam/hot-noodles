# Creator Library access repository contract

**Status:** local contract and design only. No production database adapter, schema migration, live Supabase connection or deployment is included.

## Why this boundary exists

The local gateway currently keeps creator memberships and playback sessions in process memory. That is useful for deterministic tests, but it loses state on restart and cannot coordinate multiple gateway instances. Production authorization must not depend on a process-local Map.

The repository boundary separates access policy from persistence. The current in-memory adapter is wired into the local HTTP gateway and is a reference implementation for contract tests, not durable storage.

## Required repository operations

| Operation | Required behavior |
|---|---|
| `getMembership(memberId, creatorId)` | Read one creator-scoped membership. Following a creator never grants membership. |
| `getPlaybackSession(sessionId)` | Read session state without exposing cookie secrets. |
| `createAuthorizedPlaybackSession(session, now)` | Atomically check current creator-scoped membership and insert a unique viewer/creator/asset-bound session. Persist only a hash of the opaque cookie token. |
| `createPlaybackSession(session)` | Low-level fixture/contract insertion only; gateway requests must use the authorized creation operation. |
| `touchPlaybackSession(...)` | Atomically verify viewer, active state, idle expiry and absolute expiry, then extend idle expiry without exceeding absolute expiry. |
| `authorizePlaybackRequest(...)` | For every GET/HEAD/Range request, atomically verify session binding, current creator membership, expiry and advance idle expiry. |
| `rotatePlaybackSession(...)` | In one transaction, revoke the old session and insert the replacement. Concurrent renewals must yield one winner. |
| `revokePlaybackSession(...)` | Revoke only the requesting viewer's own session. |
| `revokePlaybackSessions(filters)` | Revoke matching sessions after creator suspension/revocation, asset removal or account/session invalidation. |
| `transitionMembership(...)` | Change one creator-scoped membership and revoke its sessions atomically when suspended or revoked. Revocation is terminal; reinstatement after suspension requires a new playback session. |

All timestamps crossing the repository boundary are ISO-8601 UTC strings or explicit epoch values; adapters must normalize consistently. The gateway supplies the trusted current time. Never trust a client timestamp.

## Authorization transaction required for every media request

For every GET, HEAD and Range request, the production gateway must execute one server-side authorization operation that:

1. Loads the session by ID and verifies its viewer binding and opaque cookie hash.
2. Confirms session state is active and both idle and absolute deadlines are in the future.
3. Loads the current asset state and confirms it is published and not removed.
4. Loads the current membership for the exact `(viewer_id, creator_id)` pair, unless the viewer is the creator previewing their own asset.
5. Confirms membership is active and not expired.
6. Atomically advances the idle deadline to `min(now + idle_ttl, absolute_expires_at)`.
7. Returns only the server-side object reference needed by the storage adapter.

Do not cache entitlement decisions between requests. A signed URL or previously authorized Range request is not a continuing entitlement. The database transaction must complete before any media bytes are opened or streamed. Session creation and each media authorization must serialize against membership suspension/revocation; the local adapter exercises this with one serialized critical section.

## Proposed relational model (not a migration)

Use a dedicated, non-exposed schema such as `private_media`; do not put these tables in the existing `private` schema without a separate access review.

### `private_media.creator_memberships`

- `creator_id uuid NOT NULL`
- `member_id uuid NOT NULL`
- `status text NOT NULL CHECK (status IN ('active','suspended','revoked'))`
- `started_at timestamptz NOT NULL`
- `expires_at timestamptz NOT NULL`
- `suspended_at timestamptz NULL`
- `revoked_at timestamptz NULL`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`
- Primary key: `(creator_id, member_id)`

The table records entitlement state only. It does not define payment, pricing, billing periods, renewals, refunds or payout behavior; those remain deferred.

### `private_media.playback_sessions`

- `id uuid PRIMARY KEY`
- `viewer_id uuid NOT NULL`
- `creator_id uuid NOT NULL`
- `asset_id uuid NOT NULL`
- `cookie_token_hash bytea NOT NULL UNIQUE`
- `state text NOT NULL CHECK (state IN ('active','expired','revoked'))`
- `created_at timestamptz NOT NULL`
- `last_activity_at timestamptz NOT NULL`
- `idle_expires_at timestamptz NOT NULL`
- `absolute_expires_at timestamptz NOT NULL`
- `revoked_at timestamptz NULL`
- `expired_at timestamptz NULL`

The opaque raw cookie token is generated with a cryptographically secure random generator, sent only as a path-scoped HttpOnly cookie, and never stored. Store a one-way hash only. Do not put tokens in URLs, logs, audit records, analytics or client storage.

## Transaction and concurrency requirements

- **Create:** insert a new session with a unique ID and unique token hash; no client-provided owner, creator or asset binding is trusted.
- **Authorize/touch:** lock the session row (or use a single conditional statement) and check current membership and asset state in the same transaction. The transaction must serialize against revocation.
- **Rotate:** lock the old session, validate viewer and expiry, revoke it and insert the replacement in one transaction. A compare-and-set update on `state = 'active'` must ensure only one concurrent renewal succeeds.
- **Suspend/revoke membership:** update the exact membership row and revoke every active session for that `(viewer_id, creator_id)` pair in one transaction.
- **Remove asset:** mark the asset unavailable and revoke all sessions bound to it in one transaction.
- **Account logout/revocation:** production integration must additionally validate the relevant Supabase Auth session/revocation policy; deleting an Auth user alone does not instantly invalidate already-issued JWTs.
- **Multi-instance:** no in-process locks or caches may be correctness dependencies. PostgreSQL transactions/constraints provide cross-instance serialization.

## RLS and privilege boundary

- Keep these tables in a non-exposed schema with no direct `anon` or `authenticated` table grants.
- The gateway uses a server-only database role/connection. Never ship service-role or database credentials to React.
- Prefer a narrowly scoped server-side repository API. If SECURITY DEFINER RPCs are selected later, use a fixed empty `search_path`, explicit input validation, explicit EXECUTE grants, and an authorization review; do not grant blanket client execution.
- Add indexes for `(viewer_id, creator_id, state)`, `(asset_id, state)`, and `(state, idle_expires_at)` based on measured query plans.
- Define retention and cleanup for expired/revoked sessions without weakening immediate authorization checks.

## Local reference adapter and tests

`src/access-repository.js` provides a serialized in-memory reference adapter. `test/access-repository.test.js` verifies creator scoping, idle/absolute expiry, wrong-viewer denial, concurrent rotation, suspension/revocation invalidation and terminal membership revocation.

This adapter deliberately does **not** survive process restarts and is not wired into the existing HTTP gateway yet. The next implementation step is to replace the gateway's direct membership/session Map access with this interface, then add a real Postgres adapter only after the schema and authorization transaction have been reviewed and explicitly approved.
