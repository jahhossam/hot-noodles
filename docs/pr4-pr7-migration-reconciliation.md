# PR #4 / PR #7 — Migration Collision and Dependency Reconciliation

**Status:** Migration reconciliation staged on PR #4 and PR #7 branches. The redundant PR #4 FK migration and deferred PR #7 trust-badge migration/UI dependency were removed. No migration was applied, no branch was merged and nothing was deployed.  
**Snapshot date:** 2026-12-23  
**Live project:** Hot-noodles `uqtrujlkxkvercdcdwml`.

## 1. Executive result

The two draft PRs are independently based on the same `main` commit (`72411fa096460024f81a91ac689573ff64cbd93b)). Their staged migrations are not in the live migration history.

The live project has 15 applied migrations; its latest is `20261222225510_add_private_profile_avatar_upload_bucket`. The proposed PR migrations begin on 2026-12-23.

Three duplicate migration-version situations were initially identified. Two are now resolved by removing the unnecessary/deferred migrations; one timestamp collision remains to be resolved with a CLI-generated version:

| Version | PR #4 | PR #7 | Resolution |
|---|---|---|---|
| `20261223130000` | `profiles_auth_user_cascade` | `private_account_visibility` | Exclude the PR #4 FK migration: the live database already has a validated `profiles_id_fkey` with the exact `ON DELETE CASCADE` relationship. Keep PR #7 privacy migration at this version. |
| `20261223160000` | `media_upload_reservations` | `profile_accent_preference` | Keep both changes, but give them unique CLI-generated migration versions when the staged files are reconciled. Upload reservations must remain after the account-deletion-lock migration. |
| `20261223180000` | — | `profile_trust_badges` and `profile_website_url` | Defer the trust-badge migration entirely under the existing product decision. Keep website URL; no duplicate remains once the badge migration is excluded. |

Do not manually invent or edit timestamp prefixes. When migration authoring is separately approved, create new migration files in the intended order using the installed Supabase CLI's migration creation workflow and check the actual generated versions.

## 2. Live database facts verified

Read-only Supabase inspection returned:

- 15 applied migrations, ending at `20261222225510`.
- `public.profiles` already has:
  - constraint: `profiles_id_fkey`
  - definition: `FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE`
  - validated: `true`

Therefore PR #4's `20261223130000_profiles_auth_user_cascade.sql` is redundant. Its SQL adds a second FK with the same columns and delete behavior under a different name. It is not needed for account deletion and should not be included in a rollout. The account-deletion Edge Function can rely on the already-existing validated cascade after the other deletion prerequisites are reviewed.

The live project was not modified by this inspection. The redundant FK migration was removed from PR #4, and the deferred trust-badge migration plus its dependent profile UI were removed from PR #7.

## 3. PR #4 migration disposition

| Staged migration | Decision | Dependency / release note |
|---|---|---|
| `20261223092500_media_cleanup.sql` | Retain, subject to review | Establishes cleanup lease fields, media state constraint, post/media attachment guard and service-only deletion-claim RPC. Must be applied before deploying the matching `media-cleanup` Edge Function or enabling its frontend queue. |
| `20261223130000_profiles_auth_user_cascade.sql` | **Removed from PR #4** | Live validated cascade FK already exists. The PR #4 rollout checklist and account-deletion design were corrected; no replacement migration is needed. |
| `20261223140000_account_deletion_lock.sql` | Retain, subject to review | Creates the durable deletion lock and restrictive write guards. Must precede the upload-reservation migration. |
| `20261223160000_media_upload_reservations.sql` | Retain, subject to review and unique version | Alters `public.account_deletion_locks`, adds upload reservations and defines the reserve/confirm/begin-deletion operations. Requires the account-deletion-lock migration first. |

### PR #4 runtime dependency chain

1. Apply the media-cleanup migration before deploying `media-cleanup`.
2. Apply the account-deletion-lock migration before the upload-reservation migration.
3. Apply the upload-reservation migration before deploying the lock-aware `media-upload-url` and `account-delete` implementations that call its server-only operations.
4. Deploy the lock-aware upload/finalize functions before exposing account deletion.
5. Deploy and verify the cleanup and deletion functions before releasing the related React cleanup/deletion UI.
6. The profile/Auth cascade prerequisite is already satisfied by the live FK; the redundant PR #4 migration has been removed.

The PR #4 rollout checklist now lists the three required migrations and explicitly states that the live FK is already present. The account-deletion design was corrected to remove the old missing-FK assumption.

## 4. PR #7 migration disposition and dependencies

| Staged migration | Decision | Dependency / release note |
|---|---|---|
| `20261223130000_private_account_visibility.sql` | Retain, subject to security review | Foundation for `private.can_view_profile(uuid)`, follow requests, private-profile RLS, media-read policy and feed views. Apply before dependent profile features. |
| `20261223143000_profile_theme_preference.sql` | Retain | Adds constrained theme preference to profiles; independent of privacy helper. |
| `20261223160000_profile_accent_preference.sql` | Retain, unique version required | Adds constrained accent preference. Its current version collides with PR #4 upload reservations. |
| `20261223170000_profile_accessibility_preferences.sql` | Retain | Adds constrained motion, text-size and contrast preferences. |
| `20261223180000_profile_trust_badges.sql` | **Removed from PR #7** | Official verification applications/review, administrator badge issuance and appeals remain future Admin Panel/business-systems work. The dependent profile query, rendering and CSS were also removed. |
| `20261223180000_profile_website_url.sql` | Retain | Independent profile field; its current version is unique once the badge migration is deferred. |
| `20261223200000_profile_featured_posts.sql` | Retain | Requires existing profiles/posts and `private.can_view_profile(uuid)` from the privacy migration. |
| `20261223210000_reorder_profile_featured_posts.sql` | Retain | Requires `profile_featured_posts` from the preceding migration. |
| `20261223220000_bulk_unfeature_profile_posts.sql` | Retain | Requires `profile_featured_posts`; also updates published-post visibility, so review alongside private-profile RLS. |
| `20261223230000_profile_gallery_collections.sql` | Retain | Requires `private.can_view_profile(uuid)`; stores owner-managed collections of the owner's existing posts, not shared/group spaces. |
| `20261223240000_profile_social_links.sql` | Retain | Requires `private.can_view_profile(uuid)` for read policy. |
| `20261223250000_profile_bio_highlights.sql` | Retain | Requires `private.can_view_profile(uuid)` for read policy. |
| `20261223260000_profile_banners.sql` | Retain, separate Storage review | Requires `private.can_view_profile(uuid)`; provisions a separate private image bucket and Storage object policies. Review bucket provisioning and owner/audience checks before applying. |

The trust-badge migration and its profile display are now removed from PR #7, not merely postponed in the rollout list. They remain future Admin Panel work.

## 5. Proposed logical release order

This is a dependency order, not a set of new timestamp filenames. Exact versions must be generated and reconciled when migration authoring is authorized.

| Order | Migration | Why this position |
|---:|---|---|
| 1 | PR #4 media cleanup | Establishes the cleanup state machine and service-only claim path before the cleanup function is deployed. |
| 2 | PR #7 private account visibility | Establishes the profile audience helper and private-account policies required by later profile features. |
| 3 | PR #4 account deletion lock | Establishes the durable account freeze and serialized write guard. |
| 4 | PR #7 theme preference | Independent profile preference. |
| 5 | PR #7 accent preference | Independent profile preference; assign a unique generated version. |
| 6 | PR #4 media upload reservations | Must follow the account-deletion-lock migration; assign a unique generated version. |
| 7 | PR #7 accessibility preferences | Independent profile preference. |
| 8 | PR #7 website URL | Independent profile field. |
| 9 | PR #7 featured posts | Depends on the privacy helper and existing posts. |
| 10 | PR #7 reorder featured posts | Depends on featured-post table. |
| 11 | PR #7 bulk unfeature | Depends on featured-post table. |
| 12 | PR #7 profile gallery collections | Depends on the privacy helper and existing posts. |
| 13 | PR #7 social links | Depends on the privacy helper. |
| 14 | PR #7 bio highlights | Depends on the privacy helper. |
| 15 | PR #7 profile banners | Depends on the privacy helper; separate private Storage bucket/policy review required. |

The theme/accent/accessibility/website migrations are not functionally dependent on each other. Their relative order can be changed if the generated migration versions require it, provided every version is unique and the private-profile foundation precedes the dependent profile features.

## 6. Cross-PR policy and object interactions

The staged migrations touch related but mostly distinct database surfaces:

- PR #4 media cleanup changes `public.media_objects` lifecycle/policies, adds a post attachment trigger and creates a service-only media deletion claim operation.
- PR #7 private account visibility changes `public.follows` and `public.posts` policies, adds follow requests, replaces `private.can_view_profile` and `private.can_read_media_object`, and recreates feed-related views.
- PR #4 account deletion lock adds restrictive INSERT/UPDATE/DELETE policies to existing app tables and Storage. Those restrictive policies are intended to compose with the permissive ownership/visibility policies; PR #7 must not drop or replace the named deletion-lock policies.
- PR #4 redefines `private.boost_post_impl` to honor the deletion lock. PR #7 changes the feed/profile-total views, not that boost implementation.
- PR #7's profile features rely on the privacy helper; they must not be applied before the private-account visibility migration.
- PR #4's `private.account_can_write` and `private.account_can_write_storage` are separate from `private.can_view_profile`. Their function grants and schema usage must be reviewed together, but no blanket change to the existing `private` schema grants is authorized.

No migration should be assumed safe solely because it has a distinct filename. Review policy composition, view definitions, function EXECUTE grants, trigger ordering and Storage policy behavior as a single dependency set.

## 7. React and PR integration conflict

PR #4 and PR #7 each modify eight of the same React paths:

- `react/src/App.jsx`
- `react/src/components/MemberProfileModal.jsx`
- `react/src/components/PhotoViewer.jsx`
- `react/src/components/ProfileSettingsModal.jsx`
- `react/src/feed.css`
- `react/src/hooks/useCommunityData.js`
- `react/src/pages/DiscoverPage.jsx`
- `react/src/styles.css`

Both PRs are independently based on the same main commit. They must not be merged as if they were isolated, non-overlapping changes. After the migration plan is approved, reconcile these shared files in one integration branch/PR, preserving both feature sets and resolving duplicate imports, handlers, route state and CSS definitions. Do not merge either PR as part of this reconciliation.

## 8. Shared React integration

The eight overlapping React files now have a separate [file-by-file integration map](pr4-pr7-shared-react-integration-map.md). Preserve both branches' distinct features; do not select one side wholesale. The map is a design artifact only and does not create an integration branch or authorize a merge.

## 9. Supabase migration authoring and release gates

1. Re-fetch live migration history immediately before any migration work.
2. Reconcile the PR #4 and PR #7 files against the exact current main branch; do not rely on these snapshot filenames if either PR changes.
3. Exclude the redundant PR #4 profile/Auth FK migration.
4. Exclude the deferred PR #7 trust-badge migration.
5. Generate unique migration versions through the installed Supabase CLI workflow; do not hand-edit or invent timestamp prefixes.
6. Review each migration's SQL, grants, RLS policies, function ownership/EXECUTE privileges, triggers and Storage policy composition.
7. Resolve the eight overlapping React files in an integration branch separately from the migration review.
8. Testing remains closed until the owner explicitly reopens it.
9. No hosted migration application, Edge Function deployment, bucket change, PR merge or production release without separate explicit approval.

## 10. Current status and scope boundaries

- PR #4: open, draft, unmerged.
- PR #7: open, draft, unmerged.
- PR #6: documentation-only reconciliation target; open, draft, unmerged.
- No PR #4/#7 migrations are present in the live migration history.
- PR #4: redundant profile/Auth FK migration removed; rollout checklist corrected from four migrations to three.
- PR #7: deferred trust-badge migration and dependent profile query/render/styles removed.
- One migration-version collision remains: PR #4 upload reservations and PR #7 accent preference currently both use `20261223160000`.
- No database writes or schema changes were made during this reconciliation.
- No tests, builds or runtime checks were run.
- No Edge Functions deployed; no Storage bucket/policy changes made.
- No PR merged or production deployment performed.
- Verification badges and admin issuance/review remain deferred.
- Payments, membership sales, earnings, payouts, wallets and boost-token economy remain deferred.
- Private-media work remains separate from these photo/social and account-deletion migrations.

## 11. Source references

- [PR #4 — Improve community feed data efficiency](https://github.com/jahhossam/hot-noodles/pull/4)
- [PR #7 — Add account settings and complete member profile foundations](https://github.com/jahhossam/hot-noodles/pull/7)
- [Supabase — CLI v3 is local by default and confirms hosted changes](https://supabase.com/changelog/supabase-cli-v3)
- [Supabase — Securing your API](https://supabase.com/docs/guides/api/securing-your-api)
- [Supabase — Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)
