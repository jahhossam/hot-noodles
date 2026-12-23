# Private Media Pipeline — Architecture Review

**Date:** 2026-12-23  
**Reviewed against:** Supabase Storage architecture decision, private-media PoC procedure, local mock HTTP contract, and current Supabase documentation.  
**Status:** Design review complete; production implementation remains blocked.

## Executive finding

The processing pipeline is directionally compatible with the approved Supabase private-Storage architecture, but it needed several platform-specific constraints before it could be treated as an implementation specification. The most important issue is that Supabase Storage signed URLs are bearer capabilities whose CDN/cache behavior is not equivalent to immediate application-level revocation.

The revised design keeps Supabase as the private object store and Postgres as the control plane, while assigning media processing and long-lived byte delivery to separate worker and gateway roles. No provider, worker host, queue service, bucket, schema, migration or paid resource is selected or created.

## 1. Upload authorization and resumability — clarified

**Risk:** A short application upload-session TTL does not revoke an already issued Storage upload URL.

Supabase documents:
- Standard uploads are recommended for files up to 6 MB.
- TUS resumable uploads are recommended for larger files and unreliable networks; the documented TUS chunk size is 6 MB.
- User-JWT resumable upload requests are policy-checked on each upload request and at completion, with an upload URL valid for up to 24 hours.
- Signed upload authorization is checked when the signed URL is created. Signed upload URLs cannot be individually revoked; rotating the signing key is global, not an appropriate per-session control.

**Required design:** Use user-JWT-authenticated TUS uploads for large creator videos. Bind the opaque quarantine path to the authenticated user and a server-created upload-session record. The Storage RLS policy must reject uploads when the corresponding session is closed, expired, cancelled or otherwise invalid. Enforce both bucket maximum size and application-session byte ceiling. Finalization independently verifies the stored object, byte count and server-computed checksum.

Do not use signed upload URLs for a flow that promises prompt per-session revocation.

## 2. Private playback and CDN caching — critical clarification

**Risk:** A private bucket does not make every delivery mechanism immediately revocable. Supabase Smart CDN caches signed-URL responses. Token expiry or revocation does not purge the cached response; the documented cache can outlive the token. Authenticated Storage URL responses can also remain cached according to the user's JWT lifetime and browser cache behavior.

**Required design:**
- Never return a Supabase signed URL, authenticated Storage URL, bucket path or provider URL to the browser for Creator Library or View Once media.
- The application gateway is the only client-facing media endpoint. It authenticates and checks current claim/entitlement, asset state and session on every GET, HEAD and Range request before reading from the private origin.
- Gateway responses use private, no-store caching; do not place user-specific responses in a shared CDN or service-worker cache.
- The gateway must stream with backpressure and forward client disconnects. It must not buffer a complete video in memory.
- Storage-origin caching may be evaluated only behind the gateway, where it cannot bypass the gateway's per-request authorization. Do not claim that deleting an object or expiring a token is the immediate revocation mechanism for the client-facing route.

The exact origin access method (Storage API versus S3-compatible API) remains a PoC decision. The provider adapter exposes a range-read contract and hides origin URLs/credentials.

## 3. Range and streaming contract — clarified

The local mock currently validates single byte ranges only. Production must explicitly define supported request behavior:
- 200 for a full response where permitted;
- 206 with exact Content-Range, Content-Length and correct bytes for a supported single range;
- 416 with Content-Range bytes */length for an unsatisfiable range;
- correct HEAD metadata without sending a body;
- bounded range size and rejection of malformed or multi-range requests unless multi-range is deliberately implemented;
- backpressure, abort propagation, and no whole-object buffering.

Every new Range request is a new authorization decision. A previously authorized playback session is not an entitlement cache.

## 3A. Browser player authentication — required before UI integration

**Risk:** A native HTML `<video>` element cannot attach an arbitrary JavaScript `Authorization` or `X-Demo-User` request header to its automatic media and Range requests. The local mock's `X-Demo-User` header is deliberately fake authentication and is not a production player contract.

**Recommended first-player contract:** Keep the media route same-origin with the application (or expose it through a same-origin reverse proxy). The application backend validates the user's Supabase JWT when creating a playback session, then sets a short-lived, opaque, HttpOnly playback cookie scoped to the media route. The cookie represents only one viewer, creator, asset and playback session; it is not a Storage URL or a general account session.

Cookie and endpoint requirements:
- Set `Secure; HttpOnly; Path=/media/library/; SameSite=Lax` (or stricter where compatible); omit the `Domain` attribute so it remains host-only.
- Use a high-entropy opaque cookie value; store only a server-side hash/reference. Do not put playback credentials in query strings, referrers, logs or client-readable storage.
- Align cookie expiry with the playback session's idle and absolute expiry. Rotate/revoke it when the playback session rotates, the viewer exits, membership is suspended/revoked, or the asset is removed.
- Recheck cookie session, current entitlement, creator, asset state and requested byte range on every GET, HEAD and Range request. The cookie is an authentication handle, not an entitlement cache.
- Keep playback-session creation/renewal as protected POST operations with Origin/CSRF checks. Media GET/HEAD are read-only.
- Prefer same-origin routing. If the player and gateway must be cross-origin but same-site, the video element needs credentialed requests and the gateway must allow only the exact app origin with credentials; never use wildcard CORS with credentials. Cross-site cookie delivery is unreliable under third-party-cookie restrictions.
- If cookie-based native `<video>` delivery is not viable, the alternative is a Media Source Extensions player that fetches authenticated byte ranges with JavaScript and appends segments. That is a separate, more complex player implementation and must be tested on target Android browsers.

**Implementation boundary:** Do not copy `X-Demo-User` into production. The local mock currently proves server-side authorization and streaming mechanics only; it does not yet prove browser cookie authentication or native `<video>` playback.

## 4. Worker runtime — clarified

Supabase Edge Functions are suitable for bounded control-plane operations, not FFmpeg/FFprobe jobs or long-lived video proxying. Current published limits include 256 MB memory, 2 seconds CPU time per worker, a 150-second wall-clock limit on Free (400 seconds on Pro and above), and a 150-second request idle timeout.

The pipeline therefore separates:
- Edge Function or equivalent API operations for short authorization and state transitions;
- a dedicated isolated worker for probing, scanning, transcoding, output verification and thumbnail generation;
- a dedicated streaming gateway for playback and download delivery.

The worker must deny general network egress but allowlist the exact Storage and control-plane endpoints needed to fetch its source and persist outputs. A strict no-network sandbox would make the job impossible.

## 5. Storage promotion and database state — clarified

Object copy/move and a Postgres state transition are not one atomic transaction. Never describe a Storage promotion as an atomic database-plus-object operation.

Use immutable, unique object keys per processing attempt:
1. Write output to a new private key.
2. Verify object existence, size, checksum and media profile.
3. Commit the database pointer with a compare-and-set on asset generation, job lease and pipeline version.
4. Only after the pointer commit succeeds may the old unreferenced object be queued for cleanup.

A stale worker must not overwrite the current rendition or publish after removal, cancellation, a newer attempt or a moderation-state change. Cleanup is idempotent and reconciles database references with Storage objects; never delete Storage metadata directly with SQL.

## 6. Durable queue and retries — implementation contract

Use a durable outbox or equivalent transactional hand-off so an asset cannot be committed to queued without a recoverable job record. Assume at-least-once delivery. Require stable idempotency keys, leases/heartbeats, bounded retries, dead-letter/manual intervention, and compare-and-set state transitions.

The exact queue technology is intentionally unselected. Do not assume in-memory queues, Edge Function background tasks, or Realtime messages are a durable job system.

## 7. Processing and moderation — unchanged separation

Technical validation, malware/parser screening, copyright/consent/legal review and human moderation are distinct controls. A clean malware scan does not establish rights or safety. Automated processing never self-approves publication.

Moderator playback must also go through an authenticated, audited, purpose-bound review gateway. Do not put signed Storage URLs into moderator queues, notifications, database logs or review metadata.

## 8. Cost and current project boundaries

Supabase documentation currently lists 10 GB of included Free Plan bandwidth (5 GB cached and 5 GB uncached). This is not a media-scale guarantee. Full video playback, retries, range seeking, thumbnails and gateway-to-origin transfers must be measured separately. Recheck live pricing and quotas at the time of a future PoC.

No media PoC has been executed. No new Supabase branch/project, bucket, table, policy, function, worker, gateway or queue has been created. The live Hot-noodles project remains unchanged. The peopleknow test project remains isolated and has not been repurposed for media tests. The zero-dollar budget remains binding.

## Updated architecture decision

The approved initial direction remains:
- Supabase private Storage as the first provider for both products.
- Separate View Once claim state and Creator Library membership entitlement.
- Product-specific private storage boundaries; quarantine, processed rendition and thumbnail zones remain server-controlled.
- Provider-neutral server-side storage adapter.
- A separately authenticated gateway for every client-facing media request.
- Dedicated worker/queue for media processing.
- No Telegram, public media URLs, client-visible signed Storage URLs, HLS/DASH, payment systems or new provider in this phase.

## Remaining blockers before a real PoC

1. Owner approval of Creator Library duration, max upload bytes, output resolution/bitrate/frame-rate and retention limits.
2. A genuinely isolated, zero-cost test environment and cleanup plan. If none exists, stop; do not use production.
3. A runnable synthetic media corpus with real valid sample video files and known checksums.
4. A minimal gateway/origin prototype capable of streaming Range requests without buffering full objects.
5. A worker runtime candidate and sandbox policy that can be tested without purchasing resources.
6. Explicit acceptance of the PoC scope and any costs before execution.

## References

- Supabase Storage access control: https://supabase.com/docs/guides/storage/security/access-control
- Supabase resumable uploads: https://supabase.com/docs/guides/storage/uploads/resumable-uploads
- Supabase upload FAQ: https://supabase.com/docs/guides/storage/uploads/faq
- Supabase Smart CDN: https://supabase.com/docs/guides/storage/cdn/smart-cdn
- Supabase Edge Function limits: https://supabase.com/docs/guides/functions/limits
- Supabase Storage bandwidth and egress: https://supabase.com/docs/guides/storage/serving/bandwidth
- Supabase changelog: https://supabase.com/changelog?types=breaking-change
