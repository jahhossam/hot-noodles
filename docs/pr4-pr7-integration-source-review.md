# PR #4 / PR #7 combined integration — source review

**Initial review HEAD:** `209b5ed0ea086afc19c964581f8dc34c57943276`  
**Current remediation HEAD:** `integration/pr4-pr7-reconciled` at `9878d43ead3c176cb08d6cff5038d84871a9d930`  
**Related branches:** PR #4 and PR #7 remain open, draft and unmerged.  
**Review type:** source-only review plus read-only inspection of the live Supabase catalog, default privileges and function ACLs.  
**Disposition:** **Remediation is staged but unvalidated. Do not merge or deploy yet.**

## Executive result

The React integration is structurally coherent at source level: the profile settings page wires theme, accent, accessibility, private-account controls and incoming follow-request approval; the member profile reads the new profile features; the merged viewer and feed changes remain present.

The combined release is **not ready**. The most important issue is that the account-deletion lock does not cover the new SECURITY DEFINER profile RPCs. There is also a private Storage bucket omitted from account deletion, and a database privilege expansion that needs explicit function-level ACL review.

## Findings

### P0 — SECURITY DEFINER profile RPCs bypass the account-deletion lock

The account-deletion migration installs restrictive write policies on the existing public tables and Storage objects. Those policies do not protect writes performed by SECURITY DEFINER functions that execute with the function owner's privileges.

The PR #7 migrations add multiple SECURITY DEFINER functions that perform writes but never call `private.account_can_write(auth.uid())` or otherwise check `public.account_deletion_locks`. Some lock the caller's profile row, but a row lock alone is not a deletion-lock check; others do not take that lock at all.

Affected functions include:

- Private follow requests: `request_follow`, `respond_follow_request`, `cancel_follow_request` — `20261223130000_private_account_visibility.sql`, lines 177–269.
- Featured posts: `pin_profile_post`, `unpin_profile_post`, `reorder_profile_featured_posts` — `20261223200000_profile_featured_posts.sql`, lines 23–103, and `20261223210000_reorder_profile_featured_posts.sql`.
- Bulk profile actions: `unpin_profile_posts`, `set_profile_posts_visibility` — `20261223220000_bulk_unfeature_profile_posts.sql`, lines 3–116.
- Collections: create, update, delete, add/remove posts, set cover, and both reorder RPCs — `20261223230000_profile_gallery_collections.sql`, lines 54–304.
- Social links: `replace_profile_social_links` — `20261223240000_profile_social_links.sql`, line 29.
- Bio highlights: `replace_profile_bio_highlights` — `20261223250000_profile_bio_highlights.sql`, line 26.

**Required correction:** add an explicit caller lock check to every user-invoked SECURITY DEFINER write RPC before it mutates data. For functions that operate on multiple accounts or resources, also define the intended behavior when the other account is deletion-locked. Keep the check inside the database transaction; a frontend check is not sufficient. Then perform a complete inventory of all SECURITY DEFINER write functions, including existing ones, against the deletion lock.

### P1 — Account deletion omits the new private `profile-banners` bucket

The PR #7 banner migration creates a private Storage bucket named `profile-banners` and stores each object's path under the profile owner's ID. However, `supabase/functions/account-delete/index.ts:11` defines:

`STORAGE_BUCKETS = ["private-media", "profile-avatars"]`

The cleanup loop at line 351 only processes those two buckets. Deleting an account therefore leaves its profile-banner objects behind even though the profile row is removed.

**Required correction:** include `profile-banners` in the account deletion cleanup and review every new or existing user-owned bucket against the same deletion inventory. Do not rely on the profile row's cascade to remove Storage objects.

### P1 — Granting `USAGE` on the existing `private` schema to `anon` widens access to existing functions

The private-account migration grants schema usage to both `anon` and `authenticated` at `20261223130000_private_account_visibility.sql:62`. The live project currently has no `anon` USAGE on `private`, while `authenticated` already has it.

A read-only live catalog inspection found existing functions with PUBLIC EXECUTE ACLs, including:

- `private.boost_post_impl(uuid,text)` — SECURITY DEFINER; PUBLIC EXECUTE is retained by the replacement in the account-deletion migration.
- `private.can_read_media_object(uuid)` — SECURITY DEFINER; PUBLIC EXECUTE is retained when replaced by the private-account migration.

The live privilege check confirms `anon` currently has no schema USAGE but does inherit EXECUTE on both functions. The proposed schema grant would make that function-level access usable at the PostgreSQL privilege layer. The boost function rejects a caller with no `auth.uid()`, but it should not be unintentionally exposed. The media predicate is also a boolean authorization oracle.

**Required correction:** avoid widening the shared schema if possible. Otherwise explicitly revoke PUBLIC EXECUTE from all existing functions in `private`, then grant only the minimum required functions to their intended roles. In particular, make the required RLS helper grants explicit and restrict `boost_post_impl` to authenticated callers. Confirm whether `private` is in the Data API exposed-schema list; schema USAGE alone does not make a schema a PostgREST-exposed schema.

### P1 / conditional — Anonymous feed access and the security-invoker boost-total view are inconsistent

The live project has `security_invoker=true` on both `public.post_feed` and `public.profile_boost_totals`. The live privilege check shows:

- `anon` has SELECT on `public.post_feed`.
- `anon` does not have SELECT on `private.account_boost_totals`.
- `authenticated` does have SELECT on `private.account_boost_totals`.

The private-account migration grants SELECT on `public.profile_boost_totals` to `anon`, but its view reads `private.account_boost_totals`. The replacement statement does not explicitly restate `WITH (security_invoker=true)` even though that is the live view option. If invoker security is retained, granting access to the view alone does not grant access to its underlying table, so anonymous reads may fail. If the option is not retained, the replacement may change the view's RLS execution semantics. Anonymous reads of the feed/view chain are therefore unresolved either way.

**Required correction:** decide whether anonymous feed access is actually supported. If not, remove the unnecessary anonymous grants and document authenticated-only feed access. If it is supported, design a safe invoker-compatible projection and matching narrowly scoped RLS/table privileges. Preserve `security_invoker=true` explicitly when replacing the view.

### P2 — Account-deletion processing lease has no worker fencing/renewal

`begin_account_deletion` creates a 15-minute `attempt_token` lease in `20261223160000_media_upload_reservations.sql`. The Edge Function reads the token at `supabase/functions/account-delete/index.ts:223` and uses it when releasing the deletion lock, but does not renew the lease or verify token ownership before each destructive Storage batch and Auth deletion.

If an invocation runs beyond the lease, a retry can claim a new token while the old invocation is still executing. The old worker can continue because its token is not checked at the destructive boundaries.

**Required correction:** implement lease renewal and fencing checks before each destructive batch and immediately before Auth deletion, or otherwise prove a hard execution bound shorter than the lease with a safe recovery protocol. A token used only for release is not sufficient fencing.

## Verified positive points

- The redundant PR #4 profile/Auth cascade migration was removed; the live validated `profiles_id_fkey` already references `auth.users(id) ON DELETE CASCADE`.
- The deferred official-verification badge migration and UI were removed from PR #7.
- The auth-user profile creation trigger is SECURITY DEFINER, so the restrictive `profiles` insert policy's existing-profile check does not block the current trigger-based signup path.
- The profile settings UI includes incoming follow-request approval/decline and requester-side follow/cancel controls.
- Theme, accent and accessibility preferences are saved in SettingsPage and applied by the React ThemeSync provider.
- Private-profile content reads are consistently gated in the new profile collections, featured posts, social links, bio highlights and banner read policies; the existing comments/likes policies also evaluate the posts RLS boundary.
- Media cleanup uses an owner-bound claim, a deleting state, a lease token and an Edge Function check of the private-media bucket and owner prefix before Storage removal.

## Remediation staged on the integration branch (not yet validated)

The following source corrections are staged on `integration/pr4-pr7-reconciled`:

- Added `private.account_can_write(v_user_id)` checks to all 18 user-invoked write RPCs introduced by PR #7: follow requests, featured posts, bulk profile actions, collections, social links and bio highlights.
- Follow-request RPC execution grants are now deferred until the account-deletion-lock migration creates `private.account_can_write`. This prevents the new RPCs from becoming callable during the intermediate migration state before the lock helper exists.
- Audited the live `private` schema's function ACLs before the new anonymous schema-usage grant. The live catalog showed anonymous EXECUTE on the existing SECURITY DEFINER `private.boost_post_impl`; the privacy migration now revokes that path before granting schema USAGE. It also explicitly revokes anonymous access to the trigger-only `private.initialize_post_image_unlock`. Anonymous access remains intentional for `private.can_view_profile` and `private.can_read_media_object`; the account-deletion migration reasserts authenticated-only access for `private.boost_post_impl`.
- Made `public.profile_boost_totals` explicitly `security_invoker=true` and added an anonymous SELECT grant plus a `can_view_profile` RLS policy on `private.account_boost_totals`.
- Read-only inspection of live default privileges showed new `public` tables inherit `TRUNCATE`, `REFERENCES`, `TRIGGER` and `MAINTAIN` privileges for `anon` and `authenticated`. The staged migrations now revoke all privileges from `PUBLIC`, `anon` and `authenticated` on the six new tables (`follow_requests`, `profile_featured_posts`, `profile_collections`, `profile_collection_posts`, `profile_social_links`, `profile_bio_highlights`), then grant back only the required SELECT permissions. Their write paths remain the account-checked SECURITY DEFINER RPCs.
- Added `profile-banners` to the account-deletion Storage cleanup inventory. The React upload path uses the matching owner-prefixed object-key format.
- Added service-role RPC `renew_account_deletion_attempt` and lease renewal before each Storage removal batch, each post-deletion batch and final Auth deletion.
- The migration-version collision is resolved: `media_upload_reservations` remains `20261223160000`; the Supabase CLI-generated accent preference migration is `20261223164958_profile_accent_preference.sql`.

Static source inspection confirmed all 18 lock checks, the table ACL revocations, deferred follow-RPC grants, private-function ACL ordering, unique migration versions, banner cleanup and lease-renewal call sites. These are source-level corrections only. No migration was applied, no Edge Function deployed, and no tests, builds or runtime checks were run.

The PL/pgSQL follow-request functions refer to `private.account_can_write`, which is created in the immediately following account-deletion-lock migration. Their EXECUTE grants are withheld until that helper exists. The full ordered migration set still needs isolated SQL validation before release.

## Remaining privacy decision

The profile-banner UI issues Supabase signed URLs with a 1,800-second lifetime in both the owner settings preview and the member-profile data hook. The Storage RLS policy is checked when the signed URL is issued; a previously issued URL remains usable until it expires, even if the viewer is unfollowed or the profile becomes private in the meantime. This creates a potential 30-minute revocation delay for banner images. No change has been made because the acceptable revocation window is a product/security decision. If faster revocation is required, shorten the signed-URL lifetime (with corresponding refresh behavior) or serve banners through an authorization-checking proxy.

## Required sequence before integration PR or release

1. Preserve the migration order: media cleanup, private-account visibility, account-deletion lock, then media-upload reservations and the profile feature migrations in timestamp order.
2. Review the final combined React and SQL diff, including the six table ACL revocations and the private-schema function ACLs.
3. Keep testing closed until the owner explicitly reopens it. Once reopened, validate the complete migration set in an isolated environment, run the agreed security/functional checks, then investigate the already-known PR #7 navigation E2E failure.
4. Do not merge PR #4, PR #7 or an integration PR, apply hosted migrations, or deploy Edge Functions without separate explicit authorization.

## Verification boundary

- Live Supabase inspection was read-only: catalog, RLS policies, function ACLs, view options, and privilege checks only.
- No SQL writes, migrations, Storage bucket changes, RLS changes, grants, Edge Function deployments, PR merges or production changes were performed.
- No tests, builds, lint, or runtime checks were run as part of this source review.
- The integration branch remains a draft branch and no integration PR has been opened.
