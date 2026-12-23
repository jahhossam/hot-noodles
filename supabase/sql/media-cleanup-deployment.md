# Media cleanup deployment runbook

This feature is intentionally staged. Do not enable the frontend cleanup invocation until the database migration and Edge Function are both active.

## Current production state (read-only inspection, 2026-12-23)

- The `media_objects` table does not yet have `cleanup_lease_token` or `cleanup_lease_expires_at`.
- The live `media_objects.status` constraint currently permits `uploading`, `ready`, `moving`, `missing`, and `deleted`; it does not permit `deleting`.
- The live policies `Owners register media` and `Owners update media records` match the ownership/provider predicates preserved by `media-cleanup.sql`.
- The live `Owners delete media records` policy still exists and is removed by the staged SQL so owners cannot bypass coordinated cleanup.
- The live `posts` table does not yet have the `posts_require_ready_media` trigger.
- The `claim_media_for_deletion(uuid, uuid)` RPC and `private.guard_post_media_ready()` trigger function do not yet exist.
- The `media-cleanup` Edge Function is not deployed.
- Existing `media-url`, `media-finalize`, and `media-upload-url` functions are already active. They are not changed by this cleanup rollout.

## Required rollout order

1. **Create a tracked migration.** From the repository root, use the Supabase CLI's `migration new` command to create a timestamped migration named for coordinated media cleanup. Copy the complete contents of `supabase/sql/media-cleanup.sql` into that generated migration file. Do not invent a timestamp or apply the staged SQL outside migration history.
2. **Review the migration diff.** Confirm it contains the lease columns and check constraint, the expanded status constraint, the owner-policy restrictions, the post-media readiness trigger, and the service-role-only claim RPC.
3. **Apply the migration before deploying the function.** The Edge Function depends on the new RPC, lease columns, and `deleting` status. Do not deploy it first.
4. **Verify the database state.** Confirm both lease columns exist; `deleting` is allowed by the status constraint; `posts_require_ready_media` exists; `private.guard_post_media_ready()` exists; `public.claim_media_for_deletion(uuid,uuid)` exists; and execute is revoked from `PUBLIC`, `anon`, and `authenticated`, with execute granted to `service_role`.
5. **Confirm server secret availability.** The function reads `SUPABASE_SECRET_KEYS` (the `default` key) first and falls back to `SUPABASE_SERVICE_ROLE_KEY`. Ensure one server-side key is configured. Never put a secret/service-role key in the React app or repository.
6. **Deploy `media-cleanup`.** Use `supabase/functions/media-cleanup/index.ts` as the entrypoint and set `verify_jwt = true`. The function is called by the signed-in client and also validates the user token with Auth before using its server-side admin client.
7. **Verify deployment metadata.** Confirm the function is active and JWT verification is enabled. Confirm the SQL migration is recorded in the project's migration history.
8. **Only then merge/enable the frontend invocation.** The React retry queue is account-scoped in browser storage. It retries on app launch, focus/visibility return, and reconnect, with a minimum ten-minute retry interval and bounded backoff. It is not a server-side scheduled worker; the user must reopen the app online for queued retries to resume.

## Safety properties in the SQL and function

- A row-level lock serializes media cleanup claims against post attachment.
- A post may attach media only while its registry status is `ready`.
- The claim RPC checks for remaining post references after taking the media row lock.
- A ten-minute lease prevents concurrent cleanup requests from owning the same deletion.
- The lease token fences metadata deletion by an expired worker after another request has reclaimed the lease.
- If Storage deletion fails, the media row remains in the protected `deleting` state; new post attachments are blocked.
- The existing `posts.media_id` foreign key with `ON DELETE RESTRICT` remains the final database guard.
- Shared media is retained. Non-Supabase providers are retained until provider-specific cleanup exists.

## Rollback caution

Do not simply drop the lease columns or restore the owner-delete policy after rollout. First stop frontend invocations, inspect all rows in `deleting`, reconcile any Storage objects and metadata, and prepare a reviewed forward-fix or rollback migration that preserves the post foreign-key safety invariant.

## Current deployment status

No migration has been applied for this feature, no `media-cleanup` function has been deployed, and production has not been changed by this runbook.
