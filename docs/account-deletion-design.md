# Account deletion design

Status: backend implementation staged on draft PR #4. No account-deletion endpoint, migration, UI, or production change is activated.

## Current-state findings

Read-only inspection of the live Hot-noodles database and the current application branch found:

- The app creates a `public.profiles` row from an `auth.users` insert trigger.
- There is currently no foreign key from `public.profiles.id` to `auth.users.id`. Deleting an Auth user therefore does not currently guarantee removal of its profile and profile-owned data.
- Profile-owned relational data generally cascades from `profiles`: rooms, posts, media metadata, storage connections, follows, likes, comments, bookmarks, boost contributions, post unlocks, and notification recipients. Notification actor references use `ON DELETE SET NULL`.
- `posts.media_id` references `media_objects.id` with `ON DELETE RESTRICT`. A deletion workflow must remove a user's posts before deleting their media metadata; it must not assume that profile cascades alone will satisfy this restrictive relationship.
- Supabase-managed media uses the private `private-media` bucket and owner-prefixed object keys. Profile avatars use the public `profile-avatars` bucket and owner-prefixed object keys.
- Media metadata supports external storage providers/connections. The current app's managed upload/finalize flow uses Supabase Storage. External provider objects must not be deleted unless a provider-specific deletion integration and authorization are explicitly implemented.
- Supabase Auth admin user deletion requires a server-only secret/service-role credential. It must never be called from browser code.

## Target user experience

1. Add a clearly separated **Delete account** action under account settings.
2. Explain that deletion is permanent and removes the account, profile, posts, comments, likes, bookmarks, follows, boosts, notifications, and app-managed media.
3. Require an explicit typed confirmation (for example, the user entering `DELETE`) and a recent authenticated session. If the session is stale, require the user to sign in again before continuing.
4. Show progress and a clear retryable error if cleanup cannot complete. Do not show success or sign the user out until the server confirms completion.
5. After confirmed deletion, clear the local session and user-scoped client caches, then return to the signed-out screen.

## Server-side deletion sequence

Implement a dedicated authenticated Edge Function (proposed name: `account-delete`) with platform JWT verification left enabled.

1. Accept only POST. Extract the caller's bearer token and validate it server-side with Supabase Auth. Derive the target user ID exclusively from the validated token; never accept a target user ID from the request body.
2. Require an explicit confirmation value and, where supported by the current authentication method, recent reauthentication. Do not trust client-provided user metadata or email claims as authorization.
3. Use a server-only admin client for the cleanup operations. Keep the secret key out of the React bundle and logs.
4. Enumerate and remove the user's objects from the known Supabase buckets using owner-prefixed paths, with pagination and bounded batches:
   - `private-media/<user-id>/...`
   - `profile-avatars/<user-id>/...`
   Storage cleanup must be idempotent: already-missing objects count as cleaned; any unresolved deletion error stops the destructive database phase and returns a retryable error.
5. Delete the user's posts explicitly before deleting media metadata, satisfying the live `posts.media_id ON DELETE RESTRICT` relationship. Confirm that no posts remain for that owner before proceeding.
6. Delete the Auth user through the server-only Auth Admin API. This should cascade to `profiles` only after the missing profile-to-auth foreign key has been added and validated.
7. If Auth deletion succeeds, return success. The client then clears local auth state and caches.

## Required database migrations (written on the draft branch; not applied)

Before enabling the workflow:

- Audit for profiles whose IDs do not have a matching Auth user. Resolve any rows safely before adding a foreign key.
- Add `profiles.id -> auth.users.id ON DELETE CASCADE` only after that audit and validation. The migration must be reviewed for trigger behavior and rollback implications.
- Preserve the existing post-to-media restrictive relationship. The server workflow deliberately deletes posts before profile/Auth deletion; do not weaken this constraint just to make account deletion easier.
- Verify all other profile-owned foreign keys and cascade/set-null behavior again at migration review time.
- Do not add a public RPC that lets users delete arbitrary accounts. The Edge Function is the authenticated, narrowly scoped entry point.

## External storage handling

A user's external storage connection metadata can be removed with the profile cascade. The app must not silently delete objects from an external provider unless it has a supported provider API, valid credentials, and an explicit user-facing disclosure. If external media is enabled later, add a provider-specific cleanup phase with durable retry state before account deletion is finalized.

## Failure handling and consistency

- Storage cleanup is performed before destructive database deletion because Supabase Auth deletion can fail while Storage objects owned by that user remain.
- Every phase must be safe to retry. Repeating the request after a partial Storage cleanup should continue from the remaining objects.
- If any Storage object cannot be removed, retain the Auth user and profile, return a retryable failure, and do not report account deletion as complete.
- Once Auth deletion begins, do not attempt to recreate the account or profile automatically if a later response is ambiguous. Reconcile by checking whether the Auth user still exists through the admin API.
- Avoid logging bearer tokens, secret keys, file contents, or unnecessary personal data.
- Existing JWT access tokens can remain valid until expiry even after user deletion; the UI must clear its session immediately and sensitive server operations must continue to validate user existence/authorization.

## Delivery gates

1. Review this design and confirm the exact user-facing deletion policy.
2. Implement the Edge Function and migration on the draft feature branch only.
3. Review the SQL, storage ownership behavior, and failure/retry paths.
4. Keep the feature unavailable in production until the migration and function are explicitly approved and deployed.
5. Reopen testing only when requested. No tests, production migration, Edge Function deployment, PR merge, or release are authorized by this design document.


## Draft-branch implementation (2026-12-23)

The first backend implementation is now staged in PR #4. It is not deployed or exposed in the React UI.

- Migration: `supabase/migrations/20261223130000_profiles_auth_user_cascade.sql`.
  - Fails closed if any profile lacks a matching Auth user; it never auto-deletes orphan profile rows.
  - Adds and validates `profiles.id -> auth.users.id ON DELETE CASCADE`.
  - A read-only live preflight on 2026-12-23 returned zero orphan profiles. The migration itself remains unapplied.
- Edge Function: `supabase/functions/account-delete/index.ts`.
  - POST-only; platform JWT verification remains at its default enabled setting (there is no project `config.toml` override).
  - Revalidates the bearer token with Auth, derives the target user only from the validated session, requires `auth_time` within the last ten minutes, and requires the exact confirmation string `DELETE`.
  - Refuses media metadata outside the currently supported Supabase `private-media` owner prefix rather than silently orphaning external-provider media.
  - Recursively lists and removes only the caller's objects in `private-media` and `profile-avatars`, using bounded batches. It caps work at 1,000 objects per invocation and returns a retryable response if another invocation is needed.
  - Deletes the user's posts in bounded batches before Auth deletion, preserving the existing `posts.media_id ON DELETE RESTRICT` safeguard.
  - Uses Auth Admin deletion only from the server-side function; the secret key is never added to the React app.
- A second read-only live preflight returned zero media rows outside the supported provider/bucket/path convention. No production data was changed.

### Remaining activation gates

The durable database lock and upload-endpoint checks are now staged, but they are not active until the migrations and Edge Functions are reviewed and deployed in the correct order. The account-deletion UI is still absent. The function deliberately freezes the account for a 26-hour upload-drain window before permanent cleanup; the future UI must explain this delay and let the user resume deletion after signing in again.

The React UI is intentionally untouched. No function was deployed, no migration was applied, no PR was merged, and no tests were run (testing remains deferred).


- The implementation now pages through all owned media metadata before cleanup and checks that no other account's post references those media IDs. If a shared reference or unsupported storage location is found, it stops before removing any Storage objects.
- Retry reconciliation uses the signed JWT subject only after the platform's default JWT verification and confirms through Auth Admin whether the user is already absent, so a lost success response can be recognized without recreating the account.


## Durable deletion lock implementation (2026-12-23)

The lock is now staged in `supabase/migrations/20261223140000_account_deletion_lock.sql`.

- Adds a service-only `public.account_deletion_locks` table keyed to the Auth user. The first confirmed deletion request creates a timestamped lock; retries do not reset it. RLS is enabled and all direct anon/authenticated table privileges are revoked.
- Adds `private.account_can_write(uuid)`, a narrowly scoped security-definer predicate with a fixed empty search path and RLS disabled for its internal profile lookup.
- Adds restrictive RLS policies to profiles, rooms, posts, comments, likes, bookmarks, follows, media_objects, storage_connections, notifications, post_unlocks, and boost_contributions. Existing ownership and visibility policies remain in place; the restrictive policy additionally freezes the pending account.
- Adds a restrictive Storage policy for authenticated users. It blocks new private-media uploads, avatar uploads, object updates, and client-side deletion while the account is pending.
- Updates the SECURITY DEFINER boost implementation to check the deletion lock explicitly, because it bypasses ordinary RLS policies.

### Upload token drain

The composer uses signed TUS upload tokens. Supabase documents that signed upload tokens are valid for up to two hours and TUS upload URLs can remain resumable for up to 24 hours. A token issued before the account is locked may therefore still create or finish an upload after the lock begins.

To avoid racing the final Storage sweep:
- The new `media-upload-url` Edge Function refuses to issue new signed upload tokens once the deletion lock exists.
- `media-finalize` also refuses to register media for a locked account.
- `account-delete` keeps the account frozen for 26 hours from the first lock timestamp before it begins permanent cleanup. It returns HTTP 202 with a retry delay during this drain period. The 26-hour interval covers the documented two-hour token validity plus the 24-hour TUS session window.
- After the drain period, the function performs the existing bounded Storage cleanup, removes owned posts, and deletes the Auth user. Transient failures leave the account locked so the same deletion can be retried. Unsupported/shared media is detected before Storage removal and releases the lock for support intervention.

This is intentionally conservative and means permanent deletion is not immediate: the account is locked first, then cleanup can be completed after the upload-drain window. The staged React settings panel explains this delay and provides a password re-verification and retry flow after the safety period.

No migration has been applied, no Edge Function deployed, no PR merged, and no tests run.

## Account deletion UI and recovery (2026-12-23)

The React account settings modal now includes a separate permanent-action section in `react/src/components/AccountDeletionPanel.jsx`.

- The user must expand the danger section, type `DELETE`, and enter their current account password.
- Password sign-in is repeated immediately before invoking `account-delete`, refreshing the authentication time required by the server's ten-minute recent-authentication gate.
- The client calls the authenticated `account-delete` Edge Function. It does not send a target user ID; the server derives the account from the validated JWT.
- A first request installs the server-side lock and returns a pending response with the remaining upload-drain duration. The UI explains the 26-hour delay, shows a live countdown, and allows the user to sign out and return later.
- The deadline is saved locally as display/recovery convenience only. It is not trusted by the server; the server checks its own lock timestamp.
- After the deadline, the user reopens account settings, verifies their password again, types `DELETE`, and retries. If cleanup exceeds the per-request object budget or encounters a transient failure, the lock remains and the UI allows another retry.
- When the function confirms Auth deletion, the client signs out and clears the local session.

The panel is part of the draft React frontend only. It is not usable against production until the prerequisite migrations and Edge Functions have been reviewed and deployed. Testing remains deferred.

## Security review (2026-12-23)

A static security review of the staged workflow found and corrected two important issues:

1. **Locked-account recovery:** The first restrictive RLS draft blocked SELECT as well as writes. That would prevent the app's AuthContext from loading the profile after the user signed back in, making the 26-hour recovery path unusable. The migration now adds restrictive policies only for INSERT, UPDATE, and DELETE on user data tables and Storage. Existing SELECT policies remain authoritative, so the user can still sign in, read their account shell, and reach the recovery panel while mutations remain blocked.
2. **Deletion-lock information disclosure:** The helper function originally accepted an arbitrary user ID and returned whether that account could write. It now returns true only when the supplied ID equals the caller's `auth.uid()`, preventing authenticated callers from probing another account's lock state.

Additional hardening:
- Account deletion now refuses to proceed if any `storage_connections` row exists, even when no media metadata currently references it. There is no verified provider-specific deletion adapter, so the function must not silently remove connection metadata while leaving external objects behind.
- Cancelling the UI confirmation clears the typed confirmation and password from component state.
- Read-only inspection of the live database found the existing SECURITY DEFINER functions: `private.boost_post_impl`, media-read predicates, notification trigger, boost-recalculation trigger, and new-user profile trigger. The boost RPC is explicitly guarded in the staged migration. The other inspected functions are read predicates or database triggers; their write paths are reached through existing table policies/triggers, not direct user-callable account-deletion bypasses.

### Security review outcome

The workflow is **not approved for production activation yet**. Remaining gates:
- Apply neither migration nor Edge Function until the draft is reviewed and testing is reopened.
- Confirm the deployment configuration keeps JWT verification enabled for `account-delete`, `media-upload-url`, and `media-finalize` (Supabase Edge Functions default to JWT verification unless explicitly disabled).
- Validate the 26-hour upload-drain assumption against the exact deployed Storage/TUS configuration and ensure no alternate upload path issues tokens.
- Decide how to support account reauthentication for users who cannot use email/password (for example, provider-only identities without a password).
- Review cleanup failure recovery and external-storage support operationally.
- Run migration validation, Edge Function integration tests, RLS/Storage policy tests, and an end-to-end deletion/recovery test when the user explicitly reopens testing.

No production migration was applied, no function was deployed, no PR was merged, and no tests were run.

### Deployment configuration and current live-function state

A repository-level `supabase/config.toml` now explicitly sets `verify_jwt = true` for:
- `account-delete`
- `media-upload-url`
- `media-finalize`

Supabase documents `verify_jwt` as defaulting to true, but explicit per-function configuration reduces the chance of an unsafe deployment override. The deployment workflow must not use `--no-verify-jwt` for these functions.

Read-only inspection of the currently deployed project found:
- `media-upload-url`: active, `verify_jwt = true`.
- `media-finalize`: active, `verify_jwt = false`. Its current handler independently validates the bearer token with `auth.getUser(token)`, but the next authorized deployment should set the platform check to true using the new config.
- `account-delete`: not deployed.

No deployed function settings were changed.

### Upload expiry evidence

Current Supabase Storage documentation states:
- Signed upload URLs are valid for up to 2 hours.
- Resumable TUS upload URLs are valid for up to 24 hours.
- A final request initiated and verified before expiry may complete after the expiry time.

The 26-hour drain is therefore a conservative wait based on the published lifetimes, not a mathematical guarantee against every possible in-flight request. Before production activation, test the actual deployed upload path and consider a final second Storage sweep / reconciliation immediately before Auth deletion. The code already performs bounded recursive listing from the user's own prefix and re-lists at offset zero after each removal; it must not be treated as proof that no request can finish late without that verification.

The current React authentication screen exposes email/password sign-up and sign-in only. Password reauthentication is therefore consistent with the app's current supported login UI. If external identity providers are added later, the deletion flow must add provider-appropriate recent reauthentication or a support-assisted alternative before enabling those providers for accounts that can self-delete.

Supabase's December 2026 changelog was reviewed. The Dec 2 signed-URL expiry-claim breaking change concerns custom-generated signed URL tokens; this implementation uses Storage's `createSignedUploadUrl` API rather than constructing tokens itself, so no code change is indicated by that item.


The account-deletion handler now performs a second bounded Storage sweep after owned posts are removed and immediately before deleting the Auth user. This is a late-object reconciliation pass; it reduces the chance that an upload completing during the first cleanup pass leaves an orphan object. If the per-request deletion budget is reached, the function returns a retryable response and does not delete the Auth user in that request. This remains a mitigation, not a substitute for end-to-end expiry/race testing.


### Coordinated deployment requirement (important)

A live read-only source inspection confirms the current production functions are older than the staged deletion-aware versions:
- Live `media-upload-url` is version 1, uses the caller-scoped client, and has no explicit deletion-lock check.
- Live `media-finalize` is version 2, validates the caller token with `auth.getUser(token)`, but has no deletion-lock check and currently has platform `verify_jwt = false`.
- Live `account-delete` is not deployed.

This is expected because the deletion-lock migration has not been applied. **Do not apply the lock migration or deploy account-delete by itself.** When activation is eventually approved, the rollout must be coordinated: apply the reviewed migrations, deploy the staged lock-aware `media-upload-url` and `media-finalize` functions with `verify_jwt = true`, then deploy `account-delete` with `verify_jwt = true`. The new handlers must be live before the UI is enabled. This avoids a window where service-role media finalization can bypass the new database write lock.


### Auth-to-profile cascade prerequisite (staged 2026-12-23)

A read-only live query found **0 orphan profiles** at review time. The existing staged migration, `20261223130000_profiles_auth_user_cascade.sql`, is the single Auth-to-profile cascade migration in the draft PR.

The migration:
- Rechecks for orphan profile rows at migration time and raises an exception if any exist.
- Does not delete or rewrite orphan data.
- Adds `public.profiles(id) REFERENCES auth.users(id) ON DELETE CASCADE` as `NOT VALID`, then validates the constraint.
- Uses the Auth user's primary key, consistent with current Supabase guidance.

This is required because the live schema previously had no Auth-to-profile foreign key. Without it, deleting the Auth user would not guarantee deletion of the application profile and the records that cascade from it. The existing `posts.media_id ON DELETE RESTRICT` is preserved; the Edge Function explicitly deletes the account's posts before deleting the Auth user.

The orphan count is only a point-in-time read-only observation. The migration repeats the guard at execution time, so it fails closed if the database changes before activation.

Supabase's current guidance recommends referencing `auth.users` from the application profile table with `ON DELETE CASCADE`; Postgres cascade semantics then remove dependent rows. See the Supabase User Management and Cascade Deletes documentation.


### Final RLS and privileged-write-path review (2026-12-23)

A fresh read-only inspection of the live policies and SECURITY DEFINER routines confirmed:

- RLS is currently enabled on all 12 application tables targeted by the deletion-lock migration.
- Existing permissive policies define normal ownership/access. The staged deletion policies are restrictive write-only policies for authenticated users, so they are intended to preserve current read access while adding the account lock as an additional write condition.
- The Storage object table has existing owner-scoped upload/update/delete policies and public/read policies. The staged restrictive policies add a lock check only for authenticated INSERT, UPDATE, and DELETE; they do not block reads.
- The live user-facing SECURITY DEFINER write path that bypasses table RLS is `private.boost_post_impl`. The staged lock migration adds an explicit `private.account_can_write(actor)` check there.
- Other SECURITY DEFINER routines found in the inspected schemas are read predicates, signup profile creation, or trigger-based notification/boost-total maintenance. They are not independent client-callable write endpoints in the inspected schema. Their triggering user actions remain subject to the source-table write policies; the boost RPC itself receives the explicit lock guard.

This was a metadata/function-definition inspection only. No policies or functions were changed in the live database, and no tests were run.

### Migration sequence correction

The PR already contained `20261223130000_profiles_auth_user_cascade.sql`. A redundant second copy was briefly added during checklist preparation, then removed. The rollout checklist now uses the existing migration once, followed by `20261223140000_account_deletion_lock.sql`. The draft PR therefore has one Auth-to-profile cascade migration, not two.


### Recovery-path review update (2026-12-23)

The latest failure-path review identified and corrected a lock-release reporting flaw:

- When unsupported media, an external storage connection, or a foreign post reference blocks deletion before Storage cleanup, the function now deletes the account lock and verifies that the lock row is absent.
- It only reports the request as safely blocked/cancelled after that verification.
- If lock removal or verification fails, it returns a retryable service error and explicitly tells the user to contact support; it no longer silently reports a normal 409 refusal while leaving the account potentially frozen.

The function intentionally retains the lock after partial destructive progress (for example, some Storage objects removed or posts partly deleted). This is required to prevent new writes while the user retries cleanup. The handler is designed to resume idempotently: it re-lists Storage from offset zero, deletes remaining owned posts in bounded batches, performs final Storage reconciliation, then retries Auth deletion.

### Remaining concurrency gate: upload-token issuance versus deletion lock

Static review identified a narrow race that must be closed before production activation:

1. A media-upload-url request checks that no deletion lock exists.
2. A deletion request creates the lock immediately after that check.
3. The upload-url request may still create a signed upload token after the lock timestamp was recorded.

The 26-hour drain and final Storage sweep mitigate late uploads, but the current code does not atomically serialize token issuance against lock creation. A post-creation lock recheck alone would still leave a small race between that check and returning the token.

Before activation, replace the independent check/insert sequence with a database-serialized upload reservation protocol: reserve an upload while holding a per-account database row lock; create the signed token only after reservation succeeds; create the deletion lock under the same row lock; and make deletion wait for all pre-lock reservations to expire. Preserve a conservative expiry window for already-issued tokens from before the protocol is deployed. Do not treat the current 26-hour wait as a proof that this race is impossible.

This is a known release blocker, not a production incident. It was found by static review; no tests were run and no production state was changed.
