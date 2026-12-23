# Account deletion rollout checklist

**Status: NOT APPROVED FOR PRODUCTION ACTIVATION**

This checklist is a release gate. The account-deletion UI, migrations, and Edge Functions remain staged in the draft PR. Do not apply, deploy, merge, or expose the feature until the owner explicitly authorizes activation after testing is reopened.

## 1. Pre-activation review

- [ ] Review the complete draft PR and SQL migrations.
- [ ] Reconfirm the live `profiles_id_fkey` exists, is validated, and references `auth.users(id) ON DELETE CASCADE`; no new FK migration is required.
- [ ] Confirm the migration's orphan-profile preflight still returns zero at activation time. It must fail rather than delete or rewrite any orphan rows.
- [ ] Confirm all current profile-owned foreign keys and the `posts.media_id ON DELETE RESTRICT` dependency.
- [ ] Review the staged database-serialized upload reservation protocol and its three phases: reserve, create token, confirm token before returning it.
- [ ] Confirm the account-deletion function still removes owned posts before Auth deletion.
- [ ] Confirm supported media is limited to Supabase `private-media` and `profile-avatars` paths owned by the authenticated user.
- [ ] Confirm `begin_account_deletion` rejects external storage connections and unsupported media metadata before inserting a new deletion lock (SQLSTATE `0A000` → HTTP 409); verify no account freeze occurs.
- [ ] Confirm provider-specific reauthentication requirements if any non-password login method is added.

- [ ] Confirm JWT verification is explicitly enabled for all five user-facing Edge Functions: `account-delete`, `media-upload-url`, `media-finalize`, `media-cleanup`, and `media-url`.

## 2. Required rollout order

Do not split this sequence across an exposed release.

1. Apply the three required reviewed database migrations in dependency order:
   - `20261223092500_media_cleanup.sql` (first: adds coordinated media cleanup leases and post-attachment guards)
   - `20261223140000_account_deletion_lock.sql` (second: installs the deletion lock and serialized write guards)
   - `20261223160000_media_upload_reservations.sql` (third: adds serialized reservation, confirmation, and deletion-start RPCs; version is now unique after assigning PR #7 accent preference its CLI-generated version)
2. Deploy `media-cleanup` after its migration is active; the React cleanup queue is included in this PR and must not be released before this function is ready.
3. Deploy the staged `media-url`, lock-aware `media-upload-url`, and lock-aware `media-finalize` functions with platform JWT verification enabled. Confirm `media-url` matches the repository source.
4. Verify all four media function versions and JWT settings.
5. Deploy `account-delete` with platform JWT verification enabled.
6. Verify the deletion handler and function configuration.
7. Only then release the React UI and cleanup queue from this PR.

The lock-aware media functions must be live before the account-deletion endpoint is exposed. The current live `media-finalize` has platform JWT verification disabled and does not check the deletion lock; the staged replacement corrects both.

## 3. Required verification after testing is reopened

- [ ] Unauthenticated and invalid-token requests are rejected.
- [ ] A user cannot lock, inspect, or delete another user's account.
- [ ] A locked account can still sign in, read the profile needed for recovery, and reach the deletion panel.
- [ ] A locked account cannot create posts, comments, likes, bookmarks, follows, boosts, avatar uploads, or media uploads/finalizations.
- [ ] Every authenticated write policy calls the volatile `private.account_can_write` function, which takes the profile row lock shared with deletion start; verify no direct write path bypasses it.
- [ ] Direct avatar Storage INSERT/UPDATE/DELETE RLS checks acquire the same profile-row lock as deletion start, so an in-flight avatar write serializes before or after the deletion lock.
- [ ] Concurrent ordinary table writes and deletion start are serialized by `private.account_can_write`; verify every writable table and SECURITY DEFINER write function is covered.
- [ ] Two simultaneous deletion requests cannot both claim the destructive phase; verify the 15-minute attempt lease, stale-token fencing, and safe retry after lease expiry.
- [ ] Concurrent upload-token issuance and deletion-lock creation are serialized: if deletion wins before token confirmation, the Edge Function must not return the token; if confirmation wins, deletion must wait through the confirmed reservation expiry.
- [ ] Direct profile-avatar Storage writes serialize with deletion start through `private.account_can_write_storage`.
- [ ] A signed upload URL or resumable upload started before lock cannot leave an orphan object after the final cleanup/reconciliation.
- [ ] Storage cleanup handles nested folders, more than one page, partial failures, and retry without skipping objects.
- [ ] Foreign post references and external storage connections stop deletion safely.
- [ ] Owned posts are removed before media metadata cascades, preserving the `posts.media_id` RESTRICT constraint.
- [ ] Auth deletion removes the profile and profile-owned relational data through the existing validated `profiles_id_fkey` cascade.
- [ ] Ambiguous Auth deletion responses reconcile correctly without recreating accounts.
- [ ] The user can resume after the 26-hour drain on another session/device and sees server-authoritative status.
- [ ] A complete end-to-end deletion and recovery test succeeds in a controlled test account.

## 4. Failure handling and rollback

- If any of the three required migrations fails, stop. Do not deploy any deletion functions or expose the UI.
- If either media-function deployment fails, do not deploy `account-delete` and do not release the UI.
- If `account-delete` deployment or verification fails, keep the UI unreleased.
- Never manually remove a deletion lock to make an account usable without first reconciling any partial Storage/database cleanup.
- Do not roll back the Auth-to-profile FK casually after account deletion has begun; assess actual data state first.
- Keep the deletion endpoint unavailable until the complete sequence is verified.

## 5. Current state

- Draft PR: [#4](https://github.com/jahhossam/hot-noodles/pull/4)
- Migrations: three required migrations staged; the redundant profile/Auth FK migration removed; none applied.
- Edge Functions: staged only; no deletion function deployed.
- Existing live `media-upload-url`: version 1, JWT verification enabled, no deletion-lock check.
- Existing live `media-finalize`: version 2, JWT verification disabled, no deletion-lock check.
- Existing live `account-delete`: not deployed.
- Upload reservation and exclusive deletion-attempt lease: staged in `20261223160000_media_upload_reservations.sql` and wired into `media-upload-url` and `account-delete`; concurrency tests remain mandatory before activation.
- Recovery hardening: blocked requests now verify lock release before reporting that deletion was safely cancelled.
- Tests: deferred by owner; none run as part of this review.
- Production UI: not released from this draft PR.

**Activation remains blocked until the owner explicitly reopens testing and authorizes the rollout.**
