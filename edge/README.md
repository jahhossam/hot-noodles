# Same-origin edge entry for Hot-noodles

## Why this exists

GitHub Pages is static hosting; it cannot serve the protected Creator Library API. Native browser video requests also cannot attach the Supabase bearer token. The progressive player therefore needs the frontend and its HttpOnly playback-cookie route on one HTTPS origin.

A custom domain is **not required** for the initial deployment. A Cloudflare Worker can use its default `*.workers.dev` hostname as the public app origin, proxy the React build from GitHub Pages, and proxy `/api/*` and `/media/*` to the separately hosted Node gateway. The browser then sees the same origin for the app, session creation, cookie and byte-range playback.

## Included edge entry

`edge/hot-noodles-same-origin-worker.js` is a fixed-origin reverse proxy:
- frontend requests are served from the existing GitHub Pages project;
- `/api/*` and `/media/*` are forwarded only to the configured `GATEWAY_ORIGIN`;
- the request Origin is preserved so the gateway can enforce the exact public Worker origin;
- `Set-Cookie`, Range headers, status codes and streaming response bodies are passed through;
- it is not an open proxy and accepts only an HTTPS gateway origin.

## Deployment sequence

1. Host `private-media-local-poc/scripts/run-creator-library-gateway.mjs` as a continuously running Node.js service. Configure its required secrets, a dedicated least-privilege PostgreSQL login, TLS, health checks and backups. Set `CREATOR_LIBRARY_PUBLIC_ORIGIN` to the exact Worker `workers.dev` origin.
2. Apply the reviewed Creator Library database migrations only after explicit approval and backup.
3. Deploy `edge/hot-noodles-same-origin-worker.js` as a Cloudflare Worker. Set `GATEWAY_ORIGIN` to the HTTPS origin of the hosted Node gateway. Enable its default `workers.dev` hostname.
4. Build the React app with `VITE_CREATOR_LIBRARY_GATEWAY_URL=/same-origin`. The Pages build can still publish the static artifact; the Worker is the public entry point users should open.
5. Verify sign-in, catalogue, session cookie attributes, GET/HEAD/206 Range responses, seeking, membership revocation, asset unpublish, logout and Android playback through the Worker hostname.

## Release status and limits

This is deployment code, not a deployed service. The Node gateway is not hosted by this change; the Worker is not deployed; no domain, secrets, database migration, Storage policy or production traffic is changed. The Worker must not be advertised as ready until the Node gateway is hosted and the full end-to-end checks above pass.

The GitHub Pages URL remains directly accessible and does not provide the protected API. Use the Worker hostname as the supported public app URL once deployed. A custom domain can be attached later without changing the same-origin browser contract.
