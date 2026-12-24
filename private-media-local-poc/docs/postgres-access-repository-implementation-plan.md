# Postgres access repository implementation plan

**Status:** design plus an unconnected adapter prototype. `src/postgres-access-repository.js` implements the contract against an injected pg-compatible pool; fake-pool tests validate transaction and lock sequencing. It is not wired into the gateway and has not been executed against PostgreSQL. No SQL migration, Supabase connection, schema change or deployment is included.

## Objective

Replace the process-local reference repository with a PostgreSQL-backed implementation while preserving the gateway contract. The production repository must coordinate across gateway instances, survive restarts, and serialize session operations against creator membership changes.

## Deployment boundary

- Use a dedicated `private_media` schema, not the existing `private` schema.
- Keep the schema outside Supabase's exposed API schemas.
- No direct `anon` or `authenticated` table grants, policies or client-side queries.
- The gateway connects server-side using a narrowly scoped database role/connection. Never place service-role credentials, database URLs or cookie hashes in the React bundle.
- The existing Supabase Auth verifier remains the identity boundary. The repository accepts only the verified Auth user ID supplied by the gateway.
- Do not implement billing, payment events, prices, renewals, refunds, payouts or creator earnings in this stage.

## Tables and constraints

### `private_media.creator_memberships`

Composite primary key `(creator_id, member_id)`. Store creator-scoped membership status, start/expiry timestamps, suspension and revocation timestamps. Status is constrained to `active`, `suspended`, or `revoked`. Revocation is terminal. Reinstatement after suspension is allowed only while the original entitlement has not expired.

### `private_media.playback_sessions`

UUID primary key; viewer, creator and asset bindings; unique `cookie_token_hash bytea`; state constrained to `active`, `expired`, or `revoked`; creation/activity timestamps; idle and absolute expiry timestamps; terminal timestamps. The raw opaque cookie token is generated in the gateway and never persisted.

Required constraints:
- `idle_expires_at <= absolute_expires_at`
- `cookie_token_hash` unique and not null
- viewer, creator and asset IDs not null
- valid state values only

Suggested indexes:
- `(viewer_id, creator_id, state)`
- `(asset_id, state)`
- partial index on `idle_expires_at` for active sessions
- membership lookup is covered by the composite primary key

Add foreign keys only after confirming the final private-media asset registry and its deletion lifecycle; do not assume the existing photo `media_objects` table is the correct video asset registry.

## Transaction protocol and lock order

Use short transactions and a consistent lock order to avoid deadlocks:

1. Lock the creator-membership row first when an operation requires entitlement.
2. Lock the playback-session row second.
3. Update the session or membership.
4. Commit before opening or streaming media bytes.

Membership suspension/revocation also locks the membership row first, then revokes sessions for that exact viewer/creator pair. This matches the order used by media authorization and session renewal.

### Session creation

Within one transaction:
- For a non-owner, select the exact `(creator_id, member_id)` membership row `FOR SHARE`; require active status and `expires_at > now()`.
- Insert the new viewer/creator/asset-bound session with the cookie hash and bounded idle/absolute expiry.
- Commit. A concurrent membership transition must serialize on the membership row.

### Every media GET, HEAD and Range request

Within one transaction:
- Read the immutable session binding needed to identify the creator/member pair.
- Lock the membership row `FOR SHARE` first (owner preview bypasses membership, but not session/asset checks).
- Lock the session row `FOR UPDATE`; revalidate viewer, asset, active state, idle expiry and absolute expiry.
- Confirm current membership remains active and unexpired.
- Advance `last_activity_at` and set `idle_expires_at = LEAST(now() + idle_ttl, absolute_expires_at)`.
- Commit. Only then may the gateway open the server-side storage object and stream bytes.

The gateway must also check current asset publication/removal state before delivery. No entitlement decision may be cached across requests.

### Renewal

Within one transaction:
- Lock the exact membership row `FOR SHARE` first and require active/unexpired entitlement for non-owners.
- Lock the old session `FOR UPDATE`; verify viewer, active state and both expiries.
- Change old state to `revoked` and insert the replacement with the same viewer, creator, asset and absolute expiry.
- Commit. A conditional update on `state = 'active'` and unique replacement ID provide additional compare-and-set protection.
- Only after commit issue the replacement HttpOnly cookie and clear the old cookie.

Concurrent renewals must have exactly one winner.

### Suspension or revocation

Within one transaction:
- Lock the exact membership row `FOR UPDATE`.
- Validate allowed transition and expiry.
- Update membership state.
- Revoke all active sessions matching that `(viewer_id, creator_id)` pair.
- Commit. Future requests and renewals fail.

### Asset removal

Within one transaction, mark the asset unavailable and revoke all active sessions bound to its asset ID. The final asset table and deletion workflow are a prerequisite; the current local fixture asset map is not production persistence.

## Failure and retry behavior

- Fail closed on database timeout, connection loss, malformed rows or transaction errors.
- Do not open the Storage object if authorization cannot be committed.
- Use bounded connection-pool acquisition and query timeouts.
- Retry only transactions known to have rolled back; never blindly replay session creation or rotation after an ambiguous commit.
- Use unique IDs and idempotency keys for operations that may be retried.
- Do not cache membership/session state in process memory.
- Revoke sessions on logout/account security events according to a documented Supabase Auth revocation policy; JWT validity alone does not guarantee immediate logout invalidation.

## Required integration tests before production consideration

Run against an isolated disposable Postgres project or local Postgres instance, never the live Hot-noodles project:

1. Restart gateway: sessions remain readable and revocable.
2. Two gateway instances: either can authorize and revoke sessions created by the other.
3. Concurrent renewals: exactly one succeeds.
4. Concurrent membership suspension and media request: transaction ordering yields a consistent allow-before-revocation or deny-after-revocation result; no new request after committed revocation is allowed.
5. Membership expiry at boundary: denied at `expires_at <= now()`.
6. Wrong viewer, creator or asset binding: denied.
7. Idle expiry and absolute expiry: enforced independently.
8. Cookie hash mismatch: denied; raw token absent from database and logs.
9. Asset removal: all later requests denied.
10. GET, HEAD, valid Range, malformed Range and 416 behavior remain correct.
11. Database unavailable: fail closed without leaking storage object references.
12. Query plans and lock contention measured under representative concurrent Range traffic.

## Readiness gate

Do not create/apply migrations or connect this adapter to Supabase until:
- The private-media asset registry and foreign-key lifecycle are finalized.
- The SQL schema and exact grants/RLS posture have been reviewed.
- A disposable isolated database is explicitly approved for testing.
- Connection-pool ownership, secret storage and deployment topology are defined.
- The production cookie origin, HTTPS/Secure attributes, CSRF/Origin controls and logout/revocation policy are approved.

The local gateway still uses the in-memory repository and intentionally loses all state on restart. The Postgres adapter prototype is not wired into the gateway. Fake-pool tests do not prove real PostgreSQL syntax, constraints, lock behavior, query plans, pool lifecycle or Supabase compatibility. A disposable isolated Postgres integration test is still required before any production consideration.
