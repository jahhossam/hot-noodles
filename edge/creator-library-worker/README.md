# Native Creator Library Cloudflare Worker

## Current status

This is the first native Worker implementation slice. It is intentionally
separate from the existing same-origin static-app reverse proxy.

Implemented:
- Cloudflare Fetch API entry point (no Node HTTP server).
- `GET /healthz` without a database dependency.
- `GET /readyz` using the Cloudflare Hyperdrive binding and `pg@8.16.3`.
- Readiness rejects a database identity that is a superuser, bypasses RLS,
  or cannot assume the narrowly scoped `private_media_gateway` role.
- Automated tests for the readiness and fail-closed boundaries.

Not implemented yet:
- Supabase Auth access-token verification.
- PostgreSQL repository wiring and route handlers.
- TUS upload creation and completion verification.
- Creator membership and catalogue routes.
- HttpOnly playback-session issuance/revocation.
- GET, HEAD and byte-range video delivery.
- Worker configuration with a real Hyperdrive ID.

## Required runtime binding

The eventual Wrangler configuration must bind a real Hyperdrive resource as
`HYPERDRIVE`. Do not put a database URL in source control or Worker vars.
The Hyperdrive origin must use a dedicated PostgreSQL LOGIN role that is
not a superuser and does not bypass RLS, and is allowed to assume
`private_media_gateway`. Do not connect as `postgres`, `service_role`,
or a NOLOGIN application role.

The existing database migrations created NOLOGIN application roles. A
separate narrowly scoped LOGIN role and its secret still need to be provisioned
and reviewed before Hyperdrive can be created.

## Safety boundary

This Worker is not deployable or production-ready yet. Application routes
return HTTP 501 rather than falling back to the old Node server or exposing
data. No Cloudflare Worker, Hyperdrive resource, database role, secret, or
production route was created by this code change.

## Validation

From this directory:

```sh
npm install
npm test
npm run check
```
