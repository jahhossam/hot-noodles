# View Once production gateway architecture

## Status

Planning and implementation boundary only. This document does not enable production traffic, apply hosted migrations, provision credentials, start workers, or change the React upload contract.

The existing `private-media-local-poc/src/server.js` is a local proof-of-concept. It must remain a local/test entry point. It binds to loopback, has demo fixtures and in-memory state, and contains local-only routes. Setting `NODE_ENV=production` or enabling Supabase Auth does not turn it into a production gateway.

## Existing browser contract

The React client in `react/src/lib/viewOnceApi.js` calls the gateway using the signed-in Supabase access token and same-origin credentials. Preserve these established route families while replacing the server implementation:

- Upload lifecycle: `POST /api/uploads`, `GET /api/uploads/:id`, `POST /api/uploads/:id/attest-rights`, `POST /api/uploads/:id/complete`, `POST /api/uploads/:id/finalize`, `POST /api/uploads/:id/cover`, `DELETE /api/uploads/:id`.
- Asset lifecycle: `GET /api/assets/:id`, `POST /api/assets/:id/validate`, `POST /api/assets/:id/publish`, `DELETE /api/assets/:id`.
- View Once: `GET /api/view-once/rail`, `POST /api/view-once/:id/claim`, `POST /api/view-once/:id/start`, `POST /api/view-once/:id/complete`, `DELETE /api/view-once/:id/claim`, `GET/POST /api/view-once/:id/replies`, `DELETE /api/view-once/:id`, and `GET /media/view-once/:id`.
- Moderation: `GET /api/moderation/view-once/queue`, `GET /api/moderation/view-once/:sessionId/media`, and `POST /api/moderation/view-once/:sessionId/decision`.

The exact response shapes and status semantics must be captured in contract tests before replacing the local implementation. Creator Library routes are a separate existing product path and must not be broken by the View Once gateway work.

## Production architecture

1. **HTTP edge** — a separately deployable Node.js service with explicit route registration, request IDs, structured logs, health/readiness probes, trusted-proxy configuration, strict CORS/origin policy, request timeouts, body-size limits, and rate limits. Bind to the platform interface only behind a configured TLS-terminating reverse proxy; never expose the local mock entry point.
2. **Identity** — verify Supabase access tokens against the configured project and resolve the immutable Auth user ID. Reject demo actor headers, local test tokens, missing tokens, wrong issuer/audience, and expired tokens. Never accept a client-supplied owner ID as authority.
3. **Durable application state** — use the existing least-privilege PostgreSQL repositories and dedicated database login roles. Replace process-local upload-session, report, audit, and grant maps with durable repositories before multi-instance operation. Every read/write is owner-scoped or moderator-authorized.
4. **Upload control plane** — create server-owned upload sessions and staging object keys; bind bucket, object path, content type, maximum size, expiry and owner in the database. Browser TUS requests go directly to the private Supabase bucket under the existing narrowly-scoped RLS policies. Completion verifies server-observed object size and SHA-256 before queueing processing.
5. **Workers** — keep processing, independent validation, and abandoned-upload cleanup as separate isolated runtimes with separate database roles, Storage JWT scopes, resource limits and secrets. The gateway must not run FFmpeg or perform worker-only state transitions.
6. **Publication gate** — publication remains fail-closed until technical validation, owner rights attestation, and an independent authorized moderator decision have all succeeded atomically in PostgreSQL. The browser and gateway cannot bypass the database gate.
7. **Private delivery** — use authenticated same-origin routes and short-lived, exact-object Storage access. Do not return service-role credentials, Storage JWTs, signed object URLs, or internal Storage URLs to browsers. Re-check the current claim/lease and lifecycle state for every media request; send private/no-store and safe range headers.
8. **Operations** — deploy the gateway and workers separately; use secret-manager injection, health checks, graceful shutdown, bounded pools/concurrency, metrics/alerts, backup/restore procedures, and a tested rollback plan.

## Required implementation phases

### Phase A — contract and persistence inventory
- Freeze current React request/response contracts with tests.
- Inventory every process-local Map/array and classify it as fixture-only, cache-only, or durable business state.
- Map each production route to a repository method and least-privilege database role.
- Add a production configuration schema that rejects missing or contradictory settings at startup.

### Phase B — independent production service
- Add a new entry point and route modules; do not import the local fixture bootstrap.
- Implement strict Supabase Auth verification, request/origin protections, durable upload session access, and readiness checks.
- Port upload create/attest/complete/cancel routes first, retaining direct-to-Storage TUS uploads.
- Add integration tests against disposable local Supabase for owner isolation, invalid tokens, expired sessions, object mismatch, and replay/race cases.

### Phase C — processing, validation, moderation and publication
- Connect the existing durable worker queues through dedicated worker runtimes.
- Add hosted-like integration coverage for the exact Storage policies and JWT scopes.
- Verify the independent moderator preview/decision gate and atomic publication transition.

### Phase D — private playback and operational hardening
- Port claims, replies, rail and byte-range media delivery.
- Add multi-instance tests, load/abuse tests, observability, graceful shutdown, and operational runbooks.
- Verify Creator Library behavior remains unchanged through regression tests.

## Non-negotiable release gates

- No demo fixtures, in-memory business state, test Auth stub, local-only routes, or permissive fallback in production.
- No service-role key in the browser or ordinary request path.
- No public bucket, public media URL, or long-lived signed URL for View Once.
- No publication without database-enforced technical validation, rights attestation and independent moderation.
- No hosted migration, Storage policy change, worker provisioning, production deployment, or PR merge without explicit authorization.
- Do not advertise View Once as production-ready until all release gates are independently tested against the actual hosted project.

## Immediate next implementation task

Start Phase A with automated contract tests around the existing React API and local gateway. Then implement a production configuration validator and an independent service bootstrap that fails closed. Do not port routes until the durable repository mapping is complete.
