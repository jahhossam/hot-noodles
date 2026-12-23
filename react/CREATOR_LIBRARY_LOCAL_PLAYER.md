# React Creator Library local player integration

The React app has a development-only route for exercising the Creator Library against the isolated Node gateway:

`/#/__local/creator-library/owner-1`

## Run locally

Fetch the isolated mock source and prepare a real synthetic MP4:

```sh
git fetch origin 5f59408b08db68cdd7166d35dae52a598c197c12
git archive 5f59408b08db68cdd7166d35dae52a598c197c12 private-media-local-poc | tar -x
cd private-media-local-poc
npm run fixtures:media
npm run fixtures:normalize
```

Start the test-only Supabase Auth stub and local gateway in separate terminals:

```sh
cd react
node scripts/local-supabase-auth-stub.js
```

```sh
cd private-media-local-poc
SUPABASE_AUTH_MODE=true \
SUPABASE_AUTH_URL=http://127.0.0.1:4190 \
SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_integration_key \
MEDIA_FIXTURE_DIR=.normalized-media-fixtures npm start
```

Start the React app with the local auth adapter enabled:

```sh
cd react
VITE_CREATOR_LIBRARY_LOCAL_MOCK=true \
VITE_CREATOR_LIBRARY_SUPABASE_AUTH=true \
VITE_SUPABASE_URL=https://localauth123456789012.supabase.co \
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_integration_key npm run dev
```

Open `http://localhost:5173/#/__local/creator-library/owner-1`. The automated browser test seeds a synthetic local session. The local Auth stub accepts only its test-shaped JWT and maps it to the synthetic member identities.

## Security boundary

In Supabase Auth mode, the gateway rejects `X-Demo-User`. It extracts a bearer access token and asks the Supabase Auth `/auth/v1/user` endpoint to verify it using the server-held publishable key. The actor ID comes only from the Auth response; user-editable metadata is not used for authorization. Auth outages fail closed. The browser then receives a short-lived, path-scoped HttpOnly playback cookie; native video and Range requests use that cookie, not the bearer token.

The local Auth stub is deliberately non-cryptographic and test-only. The local gateway still uses synthetic membership fixtures after Auth verification. This validates the JWT-to-cookie exchange path, not production membership data or production media storage.

Production activation remains disabled. A production deployment still needs a real server-side entitlement repository, durable session/revocation state, the approved private Storage provider adapter and gateway hosting, HTTPS/Secure cookies, origin/CSRF protections, and operational controls. Do not expose a service-role key or media object paths to the browser. The route and local adapter are development-only and excluded from production builds.

The automated browser test uses Google Chrome with a mobile-sized viewport; it is not physical Samsung Android certification.
