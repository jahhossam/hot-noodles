# React Creator Library local player integration

The React app has a development-only route for exercising the separate Creator Library player against the isolated Node mock:

`/#/__local/creator-library/owner-1`

Fetch the isolated mock source once, then run it in one terminal:

```sh
git fetch origin 62d16e9015eb4b3f054cbd1b50c11d87831cf352
git archive 62d16e9015eb4b3f054cbd1b50c11d87831cf352 private-media-local-poc | tar -x
cd private-media-local-poc
npm run fixtures:media
npm run fixtures:normalize
MEDIA_FIXTURE_DIR=.normalized-media-fixtures npm start
```

Run the React app in another terminal:

```sh
cd react
VITE_CREATOR_LIBRARY_LOCAL_MOCK=true VITE_CREATOR_LIBRARY_DEMO_ACTOR=member-1 npm run dev
```

Open `http://localhost:5173/#/__local/creator-library/owner-1`.

The default synthetic identity `member-1` has an active mock membership. To test denial, set `VITE_CREATOR_LIBRARY_DEMO_ACTOR=expired-member-1` or `suspended-member-1` before starting Vite.

The local-only adapter sends `X-Demo-User` to catalogue and session-creation endpoints. The browser's native video element does not send that header: it relies on the short-lived, path-scoped HttpOnly playback cookie issued by the mock. Vite proxies `/api` and `/media` to the local mock on the same origin only when `VITE_CREATOR_LIBRARY_LOCAL_MOCK=true`.

For a real playable local MP4, the mock needs FFmpeg-generated normalized fixtures as shown above. The automated browser job prepares these fixtures and validates native video metadata, playback and authenticated byte-range delivery.

This route and its mock identity adapter are development-only and excluded from production builds. The CI check verifies the demo header, synthetic identity and route strings are absent from the built production assets.

This integration does not connect to Supabase, does not modify the live database, and is not production authentication. Production must exchange a real Supabase JWT for a server-authorized playback session and issue the equivalent secure HttpOnly cookie over HTTPS. Physical Android testing remains outstanding.
