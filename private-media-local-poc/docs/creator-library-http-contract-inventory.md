# Creator Library current HTTP and client contract inventory

**Status:** read-only contract inventory. No route, client, database, Storage or production behavior is changed here.

## Evidence reviewed

- `private-media-local-poc/src/server.js` local mock route handlers and access-control helpers.
- `private-media-local-poc/src/fixtures.js` synthetic Creator Library asset/catalogue fixture.
- React source tree and `react/src/hooks/useMemberProfile.js`.
- `react/src/lib/viewOnceApi.js`, which is explicitly a View Once client and must not be repurposed as the Creator Library client.

The Creator Library routes listed below are implemented in the local mock server. A separate production service now mounts only the new authenticated upload lifecycle routes (`POST /api/creators/:creatorId/library/uploads`, `GET /api/creator-library/uploads/:uploadId`, and `POST /api/creator-library/uploads/:uploadId/complete`). It does not mount the local catalogue, audit, download, membership or playback routes listed here. The inspected React source still does not expose a Creator Library API module/hook or call either route family. The current member-profile hook reads ordinary social `post_feed` and profile tables; that is not the Creator Library catalogue. Treat the routes below as the local prototype contract to preserve and formalize; they are not evidence that the full production Creator Library client or catalogue is connected.

## Existing local Creator Library routes

| Method and path | Purpose | Current authority / behavior | Durable production readiness |
|---|---|---|---|
| `GET /api/creators/:creatorId/library/catalogue` | Member catalogue | Creator owner or active member; returns published, non-removed fixture catalogue entries | No durable catalogue repository; fixture maps |
| `GET /api/creators/:creatorId/access-audit?limit=&before=` | Creator access history | Creator owner only; paginated local event array | Durable append-only audit repository exists in branch but route is not wired |
| `POST /api/assets/:assetId/download-permission` | Creator toggles per-asset downloads | Owner only; boolean `enabled`; disabling revokes local grants | Catalogue state is fixture-backed; durable grant repository exists but no durable catalogue flag |
| `POST /api/creators/:creatorId/library/:assetId/downloads` | Member requests download authorization | Asset/creator relationship, published state, active membership and downloads-enabled checks; returns a short-lived download path | Durable grants repository exists but route is not wired |
| `POST /api/creators/:creatorId/library/:assetId/playback-sessions` | Create playback session | Published asset and membership check; sets path-scoped HttpOnly cookie; token is not returned in JSON | Playback-session repository exists; asset/catalogue remains fixture-backed |
| `POST /api/playback-sessions/:sessionId/renew` | Rotate playback session | Requires active actor-owned session and rechecks current asset/membership; invalidates previous session | Durable playback repository exists |
| `DELETE /api/playback-sessions/:sessionId` | Revoke playback session | Actor-owned session; clears path-scoped cookie | Durable playback repository exists |
| `GET/HEAD /media/library/:assetId/thumbnail` | Private poster/thumbnail delivery | Local mock authorization and fixture Storage adapter | Not a production delivery path |
| `GET/HEAD /media/library/:assetId/downloads/:grantId` | Download bytes | Requires actor-bound active grant and current entitlement checks | Grant is currently process-local; durable grant repository is not wired |
| `GET/HEAD /media/library/:assetId/sessions/:sessionId` | Stream bytes | Requires HttpOnly cookie, session hash, active playback session and current entitlement | Playback session is durable-capable; asset lookup and local media transport are still mock-backed |
| `GET /api/creators/:creatorId/membership` | Member reads own membership status | Identity derived from request actor; returns membership state and dates | Membership repository exists |
| `POST /api/creators/:creatorId/memberships/:memberId/suspend` | Creator suspends a member | Creator owner only; suspension revokes that member's local download grants | Membership repository exists; durable grant revocation integration remains |

The local server also contains report/moderation routes and in-memory catalogue/report maps. Those are not part of a verified production Creator Library API.

## Important route and product boundaries

1. `POST /api/uploads` and its complete/attest/finalize/cancel endpoints are currently the View Once upload contract. Do not silently turn them into Creator Library upload routes. Creator Library needs a separate explicit upload-session route family.
2. Creator Library is individual-creator content. Do not add `room_id`, use `public.posts`, or create group/shared-account concepts.
3. Catalogue responses must never return staging keys, final Storage object keys, Storage JWTs, signed URLs, or service-role material.
4. The browser should receive only opaque asset/session/grant identifiers, safe metadata, relative same-origin delivery paths and upload progress configuration.
5. Every stream/download/thumbnail request must recheck current asset state and entitlement. A valid playback cookie or download grant must not survive membership revocation, suspension, expiry or asset removal.
6. Download permission is independent of playback permission. A member can be allowed to stream and still be denied download.
7. Local demo actor headers, fixture IDs, in-memory maps and fixed clocks are test-only. Production identity must come from verified Supabase Auth and all business state from durable repositories.

## Proposed production Creator Library upload route family

This is a new contract proposal; none of these routes currently exists in the local mock:

- `POST /api/creators/:creatorId/library/uploads` — create owner-bound durable upload session and return constrained TUS configuration.
- `GET /api/creator-library/uploads/:uploadId` — read owner-scoped session state and progress metadata.
- `POST /api/creator-library/uploads/:uploadId/complete` — verify server-observed staging object and enqueue exactly one processing job.
- `DELETE /api/creator-library/uploads/:uploadId` — cancel an unprocessed session and enqueue lease-fenced staging cleanup.

Use a dedicated Creator Library namespace so the View Once `/api/uploads` contract remains stable. The exact request/response schema, error codes, limits and idempotency semantics must be frozen in contract tests before implementing routes.

## Proposed production catalogue management routes

These are also new, not current routes:

- `PATCH /api/creator-library/assets/:assetId` — owner updates title/description and other explicitly editable metadata.
- `POST /api/creator-library/assets/:assetId/submit-review` — creator attests rights and submits processed draft for review.
- `POST /api/creator-library/assets/:assetId/publish` — only after the database publication gate confirms all prerequisites; preferably internal transition rather than a client-controlled publish bypass.
- `DELETE /api/creator-library/assets/:assetId` — owner requests removal; revokes grants/sessions and schedules safe media cleanup.

The existing download toggle, catalogue, playback, renewal, revocation and audit routes should retain their user-facing semantics while replacing mock maps with durable repositories and strict Auth.

## Next implementation sequence

1. Add contract tests for the existing local routes, including request methods, response fields, cookie attributes, authorization outcomes and Range/HEAD behavior.
2. Add tests proving that View Once `/api/uploads` remains separate and unchanged.
3. Define the new Creator Library upload route schemas and idempotency rules.
4. Implement the Creator Library PostgreSQL migration/repositories against disposable PostgreSQL.
5. Only then wire production route handlers and React client hooks.

No production client, gateway, upload route, migration, bucket, Storage policy or worker has been enabled by this inventory.
