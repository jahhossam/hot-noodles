# Hot-noodles Private Media — Local Mock

This is an isolated, dependency-free Node.js mock for the private-media architecture. It is not imported by, built into, or connected to the React production app.

## Requirements

- Node.js 22.12+
- No npm packages required

## Run

```sh
cd private-media-local-poc
npm start
```

The mock listens on `http://localhost:4179`.

## Important limitations

- Uses in-memory synthetic byte fixtures only. The returned bytes are **not playable video files**; they exist only to model HTTP response and Range behavior.
- Uses an `X-Demo-User` header as a local identity selector. This is deliberately fake authentication and must never be copied into production.
- Uses an in-memory fake storage adapter. It does not connect to Supabase, Telegram, any cloud service, or the live Hot-noodles database.
- Restarting the process resets claims, entitlements, uploads and fixture state.
- No real upload, transcoding, thumbnails, persistence, production authorization, rate limiting, or secure media delivery is implemented.
- This mock cannot prove Supabase Storage performance, real HTTP Range support, Android playback, concurrency under load, or revocation behavior in hosted infrastructure.

## Demo identities

| Header value | Role |
|---|---|
| `owner-1` | Owns the sample View Once clip and creator library |
| `member-1` | Active synthetic member of creator-1 |
| `non-member-1` | No creator membership |
| `owner-2` | Different creator; no access to creator-1 library |

Every request must include one of these values in `X-Demo-User`. Unknown values are denied.

## Example requests

Get the demo status:

```sh
curl http://localhost:4179/health
```

Claim the sample View Once clip:

```sh
curl -X POST -H 'X-Demo-User: member-1' http://localhost:4179/api/view-once/clip-a/claim
```

Read the claimed clip (synthetic bytes):

```sh
curl -H 'X-Demo-User: member-1' -H 'Range: bytes=0-99' -i http://localhost:4179/media/view-once/clip-a
```

Complete the view; subsequent requests for this clip are denied to this viewer:

```sh
curl -X POST -H 'X-Demo-User: member-1' http://localhost:4179/api/view-once/clip-a/complete
```

Read creator-library media as an active member:

```sh
curl -H 'X-Demo-User: member-1' -H 'Range: bytes=0-99' -i http://localhost:4179/media/library/library-video-a
```

The non-member and second creator should receive an authorization denial for the library asset.

## Endpoints

- `GET /health`
- `POST /api/view-once/:clipId/claim`
- `POST /api/view-once/:clipId/complete`
- `GET /media/view-once/:clipId`
- `GET /media/library/:assetId`

The library endpoint supports `?download=1`, but the sample asset has downloads disabled and therefore denies that operation even for the active member.

## Explicitly not done

No automated tests have been run. No tests are included in this first mock slice. No Supabase project, bucket, table, policy, migration, Edge Function, gateway, worker, queue, paid service or production resource has been created or changed.
