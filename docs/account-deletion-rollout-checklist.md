# Account deletion rollout checklist

**Status: NOT APPROVED FOR PRODUCTION ACTIVATION**

This checklist is a release gate. The account-deletion UI, migrations, and Edge Functions remain staged in the draft PR. Do not apply, deploy, merge, or expose the feature until the owner explicitly authorizes activation after testing is reopened.

## 1. Pre-activation review

- [ ] Review the complete draft PR and SQL migrations.
- [ ] Confirm the guarded `profiles.id -> auth.users.id ON DELETE CASCADE` migration is present.
- [ ] Confirm the migration's orphan-profile preflight still returns zero at activation time. It must fail rather than delete or rewrite any orphan rows.
- [ ] Confirm all current profile-owned foreign keys and the `posts.media_id ON DELETE RESTRICT` dependency.
- [ ] Implement and review the database-serialized upload reservation protocol. The current upload-token issuance check can race with deletion-lock creation; the 26-hour drain alone is not a proof against this race.
- [ ] Confirm the account-deletion function still removes owned posts before Auth deletion.
- [ ] Confirm supported media is limited to Supabase `private-media` and `profile-avatars` paths owned by the authenticated user.
- [ ] Confirm external storage connections and unsupported media stop deletion without silently discarding their metadata.
- [ ] Confirm provider-specific reauthentication requirements if any non-password login method is added.

## 2. Required rollout order

Do not split this sequence across an exposed release.

1. Apply the reviewed database migrations in timestamp order:
   - `20261223130000_profiles_auth_user_cascade.sql` (first: establishes the Auth-to-profile cascade)
   - `20261223140000_account_deletion_lock.sql` (second: installs the deletion lock and write guards)
2. Deploy the staged lock-aware `media-upload-url` function with platform JWT verification enabled.
3. Deploy the staged lock-aware `media-finalize` function with platform JWT verification enabled.
4. Verify both deployed function versions and their JWT settings.
5. Deploy `account-delete` with platform JWT verification enabled.
6. Verify the deployed handler and function configuration.
7. Only then release the React UI containing the account-deletion panel.

The lock-aware media functions must be live before the account-deletion endpoint is exposed. The current live `media-finalize` has platform JWT verification disabled and does not check the deletion lock; the staged replacement corrects both.

## 3. Required verification after testing is reopened

- [ ] Unauthenticated and invalid-token requests are rejected.
- [ ] A user cannot lock, inspect, or delete another user's account.
- [ ] A locked account can still sign in, read the profile needed for recovery, and reach the deletion panel.
- [ ] A locked account cannot create posts, comments, likes, bookmarks, follows, boosts, avatar uploads, or media uploads/finalizations.
- [ ] Concurrent upload-token issuance and deletion-lock creation are serialized by the reservation protocol; deletion waits until every pre-lock reservation expires.
- [ ] A signed upload URL or resumable upload started before lock cannot leave an orphan object after the final cleanup/reconciliation.
- [ ] Storage cleanup handles nested folders, more than one page, partial failures, and retry without skipping objects.
- [ ] Foreign post references and external storage connections stop deletion safely.
- [ ] Owned posts are removed before media metadata cascades, preserving the `posts.media_id` RESTRICT constraint.
- [ ] Auth deletion removes the profile and profile-owned relational data through the new FK cascade.
- [ ] Ambiguous Auth deletion responses reconcile correctly without recreating accounts.
- [ ] The user can resume after the 26-hour drain on another session/device and sees server-authoritative status.
- [ ] A complete end-to-end deletion and recovery test succeeds in a controlled test account.

## 4. Failure handling and rollback

- If either migration fails, stop. Do not deploy any deletion functions or expose the UI.
- If either media-function deployment fails, do not deploy `account-delete` and do not release the UI.
- If `account-delete` deployment or verification fails, keep the UI unreleased.
- Never manually remove a deletion lock to make an account usable without first reconciling any partial Storage/database cleanup.
- Do not roll back the Auth-to-profile FK casually after account deletion has begun; assess actual data state first.
- Keep the deletion endpoint unavailable until the complete sequence is verified.

## 5. Current state

- Draft PR: [#4](https://github.com/jahhossam/hot-noodles/pull/4)
- Migrations: staged only; none applied.
- Edge Functions: staged only; no deletion function deployed.
- Existing live `media-upload-url`: version 1, JWT verification enabled, no deletion-lock check.
- Existing live `media-finalize`: version 2, JWT verification disabled, no deletion-lock check.
- Existing live `account-delete`: not deployed.
- Known blocker: upload-token issuance is not yet atomically serialized with deletion-lock creation; the reservation protocol must be implemented before activation.
- Recovery hardening: blocked requests now verify lock release before reporting that deletion was safely cancelled.
- Tests: deferred by owner; none run as part of this review.
- Production UI: not released from this draft PR.

**Activation remains blocked until the owner explicitly reopens testing and authorizes the rollout.**
