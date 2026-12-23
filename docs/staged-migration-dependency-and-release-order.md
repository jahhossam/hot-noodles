## 7. Staged migration dependency and release-order plan

**Status:** Planning only. PR #4 and PR #7 remain separate draft/unmerged changes. No migration in this plan has been applied to the live Supabase project.

### 7.1 Staged migration inventory and disposition

The proposed order below is based on the current staged SQL and the read-only live-schema reconciliation. It is a review order, not permission to merge or release.

| Proposed order | Migration | Source | Disposition / dependency |
|---|---|---|---|
| 1 | `20261223092500_media_cleanup.sql` | PR #4 | Retain for review. It changes `media_objects` cleanup state, owner policies and a service-only deletion-claim path. Must be reviewed together with its matching cleanup Edge Function and rollback/recovery behavior. |
| 2 | `20261223130000_private_account_visibility.sql` | PR #7 | Retain for review after combined-policy review. It changes profile visibility, follows, posts, feed views and media-read authorization. It is not a substitute for View Once or creator-membership authorization. |
| 3 | `20261223140000_account_deletion_lock.sql` | PR #4 | Retain for review. It installs durable deletion locks and restrictive write guards across existing application tables and Storage. Must be checked against all policies introduced or replaced by the other staged migrations. |
| 4 | `20261223160000_media_upload_reservations.sql` | PR #4 | Retain for review only after the account-deletion-lock migration. It alters `account_deletion_locks`, creates private upload reservations and adds Storage write coordination. |
| 5 | `20261223170000_profile_accent_preference.sql` | PR #7 | Rename the staged `20261223160000_profile_accent_preference.sql` to this unique version. Independent profile preference column; keep client rollout coordinated with the migration. |
| 6 | `20261223180000_profile_website_url.sql` | PR #7 | Retain for review after assigning globally unique migration versions. Coordinate with the profile editor/client that reads and writes this field. |

### 7.2 Required collision and scope corrections

Resolve the current duplicate migration versions before either branch is considered release-ready:

1. **Version `20261223130000`:** remove PR #4's `profiles_auth_user_cascade.sql` from the rollout. The live schema already has `profiles_id_fkey` with `ON DELETE CASCADE`; the proposed second cascade FK is redundant. Do not replace it with another FK migration unless a fresh live-schema review proves the existing constraint is absent or incorrect.
2. **Version `20261223160000`:** keep PR #4's `media_upload_reservations.sql` at this version because it follows `account_deletion_lock.sql`; rename PR #7's accent-preference migration to `20261223170000_profile_accent_preference.sql`.
3. **Version `20261223180000`:** remove `profile_trust_badges.sql` from the current release scope. Verification applications, badge issuance/revocation and appeals remain deferred to the future Admin Panel/business-systems phase. The website URL migration may retain `20261223180000` once the badge migration is excluded.
4. Re-scan every migration filename across all release branches before generating or applying any migration. Version identifiers must be globally unique and lexically ordered according to actual dependencies; do not assume uniqueness within an individual PR is sufficient.

### 7.3 Dependency and integration gates

Before a future release is authorized:

- Re-fetch the live migration history and schema; confirm the baseline has not changed since this plan was written.
- Reconcile all migration files from PR #4, PR #7 and any intervening branch against one combined ordered migration list.
- Review the complete SQL, grants, RLS policies, triggers, views and functions as a single system. In particular, inspect policy composition on `profiles`, `follows`, `posts`, `media_objects` and `storage.objects`; restrictive policies and permissive policies combine, and a migration can unintentionally narrow or widen access.
- Review `private.can_view_profile` separately from media authorization. It controls profile audience visibility; it does not authorize View Once claims, private creator-library metadata, playback, Range requests or downloads.
- Review every `SECURITY DEFINER` function for a fixed search path, explicit caller authorization, minimal grants and safe exposure. Confirm no user-editable metadata is trusted for authorization.
- Confirm service-only functions are not executable by `anon` or `authenticated`, and that service-role credentials never reach the client.
- Review the `media_cleanup` SQL and matching Edge Function as one release unit. The SQL alone does not complete media cleanup.
- Review account-deletion lock behavior against all write paths, including direct Storage uploads, signed upload-token issuance, profile edits, social writes and in-flight requests.
- Confirm each client change is compatible with the schema at the moment it is deployed. Where a new client requires a new column/table/function, use an expand → deploy compatible client/server → backfill if needed → contract sequence; do not remove old behavior before old clients are no longer active.
- Prepare a per-migration backup/recovery and rollback decision. For destructive or policy-tightening changes, prefer a forward corrective migration when rollback could reopen access or lose data.
- Recheck the staged Edge Function configuration and JWT verification settings before any deployment; do not infer that SQL migration success makes an Edge Function safe.

### 7.4 Future release sequence

1. **Freeze and inventory:** pause migration edits; record exact PR head SHAs and the live database migration baseline.
2. **Correct staged files:** remove the redundant cascade FK and deferred badge migration; rename the accent migration; verify unique versions.
3. **Combined security review:** review all SQL and related Edge Function/client changes together, including RLS policy interactions and function privileges.
4. **Non-production validation:** only after the owner explicitly reopens testing, validate the ordered migration set against a representative non-production database and run targeted authorization/regression checks. No tests are authorized by this document.
5. **Owner release approval:** present the exact migration list, code SHAs, expected effects, risks, recovery plan and client/server deployment order for explicit approval.
6. **Controlled rollout:** apply only the individually approved migrations in order; deploy matching server functions and compatible clients at the documented gates; inspect migration history and access behavior after each approved step.
7. **Closeout:** update the live-schema reconciliation and roadmap only after the release is actually confirmed.

### 7.5 Explicit exclusions

This release plan does not authorize or include View Once media implementation, creator-library tables or Telegram integration, payment or payout systems, wallets/credits, boost-token economy, verification/badge administration, notifications, tests, production migration application, Edge Function deployment, PR merge or production release. Those remain governed by their separate roadmap phases and explicit approval gates.

