# Native Creator Library Cloudflare Worker

## Current status

This is the first native Worker implementation slice. It is separate from
the existing same-origin static-app reverse proxy.

Implemented:
- Cloudflare Fetch API entry point (no Node HTTP server).
- `GET /healthz` without a database dependency.
- `GET /readyz` using the configured Cloudflare Hyperdrive binding and
  `pg@8.16.3`.
- Readiness rejects a database identity that is a superuser, bypasses RLS,
  or cannot assume the narrowly scoped `private_media_gateway` role.
- Supabase Auth bearer-token parsing and server-side `/auth/v1/user`
  verification helper, with timeout and fail-closed error mapping.
- Authenticated `GET /api/creators/:creatorId/membership`, including owner
  self-identification, member-state lookup, expiry evaluation and explicit
  `private_media_gateway` role switching.
- Authenticated `GET /api/creators/:creatorId/library/catalogue`, with active
  membership enforcement, creator/member visibility rules, approved-publication
  filtering, and keyset pagination.
- Authenticated playback-session creation and revocation at
  `/api/creators/:creatorId/library/assets/:assetId/playback-session`; session
  secrets are random, only SHA-256 hashes are persisted, and cookies are scoped,
  Secure, HttpOnly and SameSite=Lax.
- Protected `GET`/`HEAD` video playback at
  `/api/creators/:creatorId/library/assets/:assetId/playback`, with session and
  membership revalidation, exact-object ES256 Storage delivery tokens, streamed
  MP4 responses, single byte-range support, and append-only access auditing.

Playback delivery requires these Worker secrets/variables before deployment:
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_PROJECT_REF`, and
`SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK` (an ES256 P-256 private JWK
with a non-empty `kid`). The private JWK must match the public key registered
for the `private_media_creator_library_delivery_worker` role in Supabase.
- Wrangler dry-run validation and automated tests for readiness and Auth.

Not implemented yet:
- Application route handlers and PostgreSQL repository wiring.
- TUS upload creation, completion verification and cancellation.
- Creator membership and catalogue routes.
- Playback-session issuance/revocation and byte-range video delivery.
- Production deployment and live end-to-end verification.

## Runtime configuration

Wrangler binds the existing Hyperdrive resource as `HYPERDRIVE`. The
Hyperdrive origin must use a dedicated PostgreSQL LOGIN role that is not a
superuser and does not bypass RLS, and that can assume
`private_media_gateway`. Do not connect as `postgres`, `service_role`,
or a NOLOGIN application role.

The Worker will also require `SUPABASE_URL` and
`SUPABASE_PUBLISHABLE_KEY` as runtime configuration before Auth-backed
routes are enabled. Never put a Supabase secret/service-role key or database
password in source control or frontend code.

## Safety boundary

This Worker is not production-ready. Application routes currently return
HTTP 501 rather than falling back to the old Node server or exposing data.
The Wrangler dry-run only validates bundling/configuration; it does not prove
that Hyperdrive can connect to Supabase or that the deployed Worker is ready.

## Validation

From this directory:

```sh
npm install
npm test
npm run check
npm run dry-run
```
