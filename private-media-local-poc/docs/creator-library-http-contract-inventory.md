# Creator Library current HTTP and client contract inventory

**Status:** read-only inventory of the current production gateway and the remaining client/API gaps. This document does not enable deployment or hosted migrations.

## Evidence reviewed

- `private-media-local-poc/src/server.js` local mock routes and fixture behavior.
- `private-media-local-poc/src/creator-library-production-server.js` production gateway route dispatch.
- `private-media-local-poc/src/creator-library-upload-http.js` authenticated upload lifecycle.
- PostgreSQL membership, catalogue, playback-target and access-audit repositories.
- React source tree, including `react/src/hooks/useMemberProfile.js` and `react/src/lib/viewOnceApi.js`.

The production gateway now mounts authenticated Creator Library upload, membership, catalogue, playback-target and access-audit routes. The React application still has no Creator Library API module/hook or connected Creator Library screens. `useMemberProfile` reads ordinary social profile/feed data, not the Creator Library catalogue. `viewOnceApi.js` is specifically for View Once and must not be repurposed as the Creator Library client.

## Production Creator Library routes currently mounted

| Method and path | Purpose | Production authority / behavior | Remaining limitation |
|---|---|---|---|
| `POST /api/creators/:creatorId/library/uploads` | Create upload | Supabase Auth; creator must equal authenticated actor; durable upload session and constrained TUS capability | No React Creator Library upload client |
| `GET /api/creator-library/uploads/:uploadId` | Read upload state | Owner-scoped durable session lookup | No React progress/resume UI |
| `POST /api/creator-library/uploads/:uploadId/complete` | Verify and queue | Verifies server-observed staging object metadata/checksum; idempotent processing queue transition | Live Supabase Storage/RPC integration still needs hosted E2E |
| `DELETE /api/creator-library/uploads/:uploadId` | Cancel upload | Owner-scoped cancellation; durable cleanup job; processed sessions cannot be cancelled | Cleanup worker requires real host/runtime validation |
| `GET /api/creators/:creatorId/membership` | Read membership | Actor identity from verified Supabase Auth; creator sees owner status, member sees own state | No membership purchase/checkout flow |
| `PATCH /api/creators/:creatorId/members/:memberId/membership` | Suspend/reinstate member | Creator-only state transition through durable membership repository | No React creator management UI |
| `GET /api/creators/:creatorId/library/catalogue` | Read catalogue | Creator sees own eligible assets; members require active membership; keyset pagination | No React catalogue/player integration |
| `GET /api/creators/:creatorId/library/assets/:assetId/playback` | Obtain playback target | Checks current publication and membership; issues short-lived viewer-bound private Storage delivery token | Real hosted Storage policy and browser playback E2E remain outstanding |
| `GET /api/creators/:creatorId/access-audit?limit=&before=` | Creator access history | Creator-only, durable paginated access audit | No React audit screen |

All these routes use verified Supabase Auth and durable PostgreSQL repositories. The production server does not mount the local mock's `X-Demo-User` identity mechanism.

## Local mock routes not yet promoted to production

| Method and path | Purpose | Current status |
|---|---|---|
| `POST /api/assets/:assetId/download-permission` | Creator enables/disables per-asset downloads | Local fixture behavior only; no production download toggle |
| `POST /api/creators/:creatorId/library/:assetId/downloads` | Member requests download authorization | Local fixture behavior only; durable production grant flow not wired |
| `GET/HEAD /media/library/:assetId/downloads/:grantId` | Deliver authorized download bytes | Local fixture behavior only |
| `POST /api/creators/:creatorId/library/:assetId/playback-sessions` | Create cookie-based playback session | Local mock only; production uses a viewer-bound short-lived Storage delivery target |
| `POST /api/playback-sessions/:sessionId/renew` and `DELETE /api/playback-sessions/:sessionId` | Renew/revoke playback session | Local mock only |
| `GET/HEAD /media/library/:assetId/thumbnail` | Private poster delivery | Local fixture behavior only; production poster delivery path still needs completion |
| Local report/moderation routes | Report content and moderation | In-memory mock behavior only; no production report workflow |

## Important boundaries

1. Keep View Once `/api/uploads` separate from Creator Library `/api/creators/:creatorId/library/uploads`.
2. Creator Library is individual-creator content. Do not add `room_id`, use `public.posts`, or introduce group/shared-account concepts.
3. Never return staging keys, final Storage object keys, Storage JWTs, signed URLs, or service-role material in catalogue/API responses.
4. Browser responses should contain only opaque identifiers, safe metadata, relative paths or constrained upload configuration.
5. Every playback/download/poster request must recheck current asset state and entitlement. Membership suspension, expiry, revocation or asset removal must block subsequent requests.
6. Download permission is independent of playback permission.
7. Local demo headers, fixture IDs, in-memory maps and fixed clocks are test-only. Production identity must come from verified Supabase Auth and business state from durable repositories.
8. CI and local mocks do not prove hosted Supabase Storage policies, real Android playback, real XFS quota enforcement or production worker capacity.

## Remaining implementation sequence

1. Add a separate Creator Library React API client and hooks using Supabase session tokens and the configured gateway origin. Do not reuse `viewOnceApi.js`.
2. Connect creator upload, resumable progress, cancellation and processing status to a creator-facing screen.
3. Connect member catalogue and protected playback to the member-facing experience.
4. Add creator metadata editing and an explicit review/submission workflow before publication.
5. Implement production download permissions and delivery only after the playback/catalogue path is fully verified.
6. Complete live hosted migration, Storage-policy, RPC and browser E2E checks only with explicit deployment authorization.
7. Provision a real isolated processing host with enforced XFS project quota and prove writes fail at the configured hard limit before opening the production worker gate.

No hosted migration, production deployment, bucket/policy change or production worker has been started by this inventory.
