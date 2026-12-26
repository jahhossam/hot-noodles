# Creator Library processing Storage boundary

This document describes the branch-only Storage capability for the future long-form processing worker. It does not enable a production worker or apply anything to the hosted Supabase project.

## Buckets

- `creator-library-staging`: private TUS ingress. The creator's own Supabase Auth JWT can upload only to the exact active upload-session key.
- `creator-library-private`: private final output. Allowed types are MP4 video and JPEG poster. The bucket limit is 2,000,000,000 bytes per object.

Final objects use deterministic keys:

- `<creator UUID>/<upload-session UUID>/video.mp4`
- `<creator UUID>/<upload-session UUID>/poster.jpg`

Neither bucket is public. The final bucket has no browser read, update or delete capability.

## Processing Storage role

Migration `20261226240000_creator_library_processing_storage.sql` creates `private_media_creator_library_processing_storage_worker` as `NOLOGIN NOINHERIT NOBYPASSRLS`, granted to Supabase's `authenticator` only for signed custom-role JWTs.

Its direct Storage privileges are limited to:

- SELECT on `storage.objects`
- INSERT on `storage.objects`
- SELECT on `storage.buckets`

It has no UPDATE or DELETE privilege, and no direct SELECT on the private-media upload-session or processing-job tables. SECURITY DEFINER boolean policy helpers check the durable database state.

## Token scope

The server-side issuer creates a JWT with a maximum 60-second lifetime. Each token binds:

- creator ID and upload-session ID;
- processing-job ID and current lease token;
- one exact bucket and object key;
- one operation (`select` or `insert`);
- content type and expected byte count.

The helper accepts a staging read only for the source key while the upload session and processing job are both in the processing state and the lease remains live. Final output access is limited to the deterministic video/poster paths for the same lease. An insert must use the expected MIME type and, when Storage supplies size metadata, the expected byte count.

The processing role cannot access final objects after its lease expires or the job completes. It cannot overwrite or delete an object. A later cleanup/removal capability must be designed separately.

## Verification

The disposable local Supabase workflow runs `smoke-local-creator-library-processing-storage.mjs`. It creates a real TUS staging object, moves its database session into processing through the PostgreSQL repository, claims a job lease, and then verifies:

- the active lease can read its exact staging source;
- a wrong lease cannot read the source;
- the active lease can create and read its deterministic final MP4;
- a different job cannot read that final object;
- an authenticated creator cannot read the final object directly;
- the processing role cannot delete the final object.

The live test passed in [run 51944707546](https://github.com/jahhossam/hot-noodles/actions/runs/51944707546).

## Remaining work

This is a Storage authorization boundary, not a complete media processor. The following remain before a production Creator Library worker can run:

1. A resource-limited FFmpeg/FFprobe processing implementation with explicit duration, resolution, frame-rate, codec, memory, CPU and disk policies.
2. A durable, lease-fenced repository operation that registers final video and poster rows in the canonical `public.media_objects` table and atomically completes the catalogue asset. It must respect the hosted table's actual RLS and constraints; do not add a parallel media-object registry.
3. Technical validation of the generated outputs and create-only hash reconciliation for retries.
4. Malware/parser screening, moderation, rights/consent review and the publication gate.
5. A production worker runner with isolated filesystem, no service-role credential, bounded concurrency, heartbeat, retry/dead-letter and operational monitoring.
6. Hosted-project migration and Storage-policy verification, performed only after explicit authorization.

No hosted bucket, policy or migration has been changed. No production worker has been started.
