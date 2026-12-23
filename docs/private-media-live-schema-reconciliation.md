> **Architecture decision update — 2026-12-23:** The owner has approved Supabase private Storage as the initial storage provider for both View Once and the Creator Library. Telegram hosting, bot/channel origin, Telegram upload/retrieval adapters and Telegram-specific delivery assumptions are superseded and must not be implemented. The authoritative current design is [Private Media — Supabase Storage Architecture](private-media-supabase-storage-architecture.md). This approval is documentation-only: no bucket, policy, migration, worker, gateway, paid resource, test, deployment or production change is authorized. View Once claims and creator membership authorization remain separate. The storage provider must remain replaceable based on measured performance and cost.

# Hot-noodles Private Media — Live Schema and Draft Migration Reconciliation

**Status:** Read-only reconciliation completed; findings are design guidance, not approval to merge or apply migrations  
**Inspection date:** 2026-12-23  
**Project:** Hot-noodles Supabase project `uqtrujlkxkvercdcdwml`  
**Repository:** `jahhossam/hot-noodles`  
**Compared drafts:** PR #4 (community/media reliability and account deletion), PR #7 (profile/settings foundations), PR #6 (documentation roadmap)

No database objects, Storage buckets, policies, Edge Functions or migrations were changed during this inspection. No tests were run. All draft PRs remain unmerged.

## 1. Executive result

The live database is a clean foundation for the existing individual-account, photo-post product, but it does not yet contain the specialized View Once or creator-library data model.

The proposed private-media entities are not duplicates of existing live tables. They should be added as separate feature domains, reusing Supabase Auth and the existing profile identity only.

The reconciliation identified three important migration-preparation issues:

1. **PR #4's profile cascade migration is redundant against the live database.** The existing `profiles_id_fkey` already references `auth.users(id)` with `ON DELETE CASCADE`; adding another cascade FK on the same column is unnecessary.
2. **PR #4 and PR #7 contain duplicate migration version timestamps.** Three version collisions must be resolved before the drafts can be combined into a single migration history.
3. **PR #7 contains a staged profile-badge table**, including a `verified` badge. Badge issuance, verification review and appeals are deferred to the future Admin Panel/business-systems phase and must not be included in an approved current rollout.

These findings are not a reason to apply or merge either PR. They need review and correction in the relevant draft branches first.

## 2. Live Supabase inventory

The connected project is active and reports PostgreSQL 17.12.0.012.

The live migration history contains **15 applied migrations**, all with versions beginning `20261222`. The inspected application relations are:

| Schema | Live relation | Current role |
|---|---|---|
| public | profiles | Canonical member profile; `id` references Auth user |
| public | rooms | Existing one-owner personal room relation |
| public | posts | Individual photo-post metadata |
| public | media_objects | Existing private media-object registry |
| public | storage_connections | User-owned external storage connection metadata |
| public | follows | Follow relationships |
| public | likes | Post likes |
| public | comments | Post comments |
| public | bookmarks | Saved posts |
| public | post_unlocks | Existing post unlock records |
| public | boost_contributions | Existing boost contribution records |
| public | notifications | Existing notification records |
| private | account_boost_totals | Private aggregate boost totals |

RLS is enabled on every inspected application table.

### Existing profile identity

The live `public.profiles.id` foreign key is already:

`FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE`

Constraint name: `profiles_id_fkey`.

This is the exact relationship PR #4's `20261223130000_profiles_auth_user_cascade.sql` attempts to add again under a second constraint name. The PR migration should be revised to detect the existing cascade and do nothing, or be removed if its only purpose is already satisfied. Do not apply the duplicate constraint.

### Existing media registry

The live `public.media_objects` table already stores:
- owner ID
- storage provider and optional storage connection
- bucket name and object key
- MIME type and byte size
- optional SHA-256 checksum
- media lifecycle status
- creation time

Its default bucket is `private-media`. The live `private-media` bucket is non-public, has a 50 MiB upload limit and currently allows image MIME types (JPEG, PNG, WebP, AVIF and GIF). The separate `profile-avatars` bucket is public and has a 5 MiB limit.

There is currently **no dedicated View Once bucket** and no creator-library Telegram origin.

The existing photo-media functions include `media-upload-url`, `media-finalize` and `media-url`. These are part of the existing photo-media path. Do not assume they provide viewer-bound View Once claims, revocable per-request authorization or creator-library entitlement enforcement. In particular, do not reuse an ordinary signed-URL issuance path for the proposed strict View Once delivery contract.

### Existing external storage connections

`storage_connections` supports user-owned provider metadata such as Supabase, S3, R2 and Google Drive. It is not a suitable substitute for the proposed private Telegram archive mapping: Telegram is a server-controlled origin, not a creator-supplied storage credential. Keep Telegram channel/file references and bot credentials in a server-only adapter boundary.

## 3. Comparison with the proposed private-media model

| Proposed entity/domain | Existing live equivalent | Reconciliation |
|---|---|---|
| status_cubes | None | New View Once domain |
| status_clips | None | New View Once domain |
| status_view_claims | None | New viewer/clip claim state |
| status_view_events | None | New append-only claim events |
| status_replies | None | New private owner-directed replies |
| creator_libraries | None | New creator-library domain |
| creator_library_videos | posts is superficially similar | Do not reuse posts; creator videos must stay outside all photo feeds |
| creator_media_assets | media_objects partially overlaps | Existing registry is image-oriented and tied to current photo delivery/cleanup assumptions; do not reuse without a separate reviewed asset-registry design |
| creator_media_origin_map | storage_connections superficially overlaps | Keep Telegram origin mapping separate and server-only |
| creator_upload_sessions / parts | None | New upload-control domain |
| creator_media_jobs | None | New durable processing/origin job domain |
| creator-specific entitlement | None | Future authorization dependency; financial activation deferred |
| creator_playback_sessions | None | New viewer-bound playback session domain |
| creator_download_events | None | New private authorization audit domain |

The existing profile identity is reusable. The existing photo-post, photo-media, unlock, boost and notification tables are not substitutes for the new private-media lifecycle.

### Architectural boundary

- Main Home, Following, Discover and Saved feeds remain photo-only.
- Do not put creator-library videos in `posts` or use ordinary post media URLs for creator playback.
- Do not attach View Once claims to `post_unlocks` or `boost_contributions`.
- Keep View Once claim state distinct from creator membership entitlements.
- Keep creator-library Telegram origin mapping distinct from user-managed `storage_connections`.
- Do not use the public `profile-avatars` bucket for private media.
- A dedicated private View Once bucket remains a future gated change; it was not created.
- Temporary creator upload staging and Telegram origin delivery remain separate lifecycle stages.

## 4. PR #4 — staged account deletion and media reliability dependencies

PR #4 currently contains four database migrations relevant to the existing media/account foundation:

| Migration | Intended responsibility | Dependency / reconciliation |
|---|---|---|
| `20261223092500_media_cleanup.sql` | Adds media deletion state/lease, protects post attachment, creates service-only deletion claim RPC | Builds on live `media_objects` and `posts`; must be reviewed with matching cleanup Edge Function changes |
| `20261223130000_profiles_auth_user_cascade.sql` | Adds Auth-user cascade to profiles | Redundant: live `profiles_id_fkey` already has ON DELETE CASCADE |
| `20261223140000_account_deletion_lock.sql` | Creates durable account-deletion lock and restrictive write guards | Depends on live profile/social/media tables, private schema and Storage policies |
| `20261223160000_media_upload_reservations.sql` | Adds server-only upload reservations and serializes upload token issuance with account deletion | Depends on `account_deletion_locks` from the preceding PR #4 migration |

PR #4's migration order is internally dependent: the account-deletion-lock migration must precede media-upload-reservations. Its Edge Function changes must be reviewed together with those migrations; a database-only application would not complete the workflow.

The media cleanup migration extends the existing `media_objects.status` lifecycle with `deleting`, adds a cleanup lease and fences deletion claims. Any future private-media asset registry must not accidentally inherit or bypass this cleanup protocol.

PR #4 remains staged. None of these four migrations appears in the live 15-migration history.

## 5. PR #7 — staged profile/settings dependencies

PR #7 adds profile preferences, privacy and profile presentation features. Its private-account visibility migration introduces `private.can_view_profile(uuid)`, changes follows/posts visibility and changes media-read authorization. Several later profile features depend on that helper.

The dependency order must therefore preserve the private-account visibility foundation before the dependent profile tables/policies/functions.

PR #7 includes:
- private-account visibility and follow requests
- theme, accent and accessibility preferences
- profile trust badges
- website URL
- featured posts
- gallery collections of existing published photo posts
- social links
- bio highlights
- profile banners and a private banner bucket

These staged profile features do not create a creator library, View Once media, membership entitlement, Telegram origin, video playback or download system.

### Deferred trust badges

PR #7's `20261223180000_profile_trust_badges.sql` creates `public.profile_badges` with keys including `verified`, `creator` and `early_member`.

The user has deferred official verification, badge issuance/review and appeals until the future Admin Panel/business-systems phase. Keep this migration and any badge-issuance surface out of the current approved implementation sequence. Do not deploy or expose it now.

### Private-profile helper boundary

The staged `private.can_view_profile(uuid)` helper is a profile audience rule, not a universal private-media entitlement function.

If PR #7 is later reviewed and applied, it may be reusable for profile visibility checks where that exact rule is intended. It must not automatically decide:
- whether a user can see a View Once clip,
- whether a viewer may claim or replay a clip,
- whether a user has an active creator-specific membership,
- whether creator video bytes or downloads are authorized.

Those decisions require separate domain-specific authorization checks.

## 6. Migration version collisions — must resolve before any combined rollout

The following staged files have identical timestamp prefixes. Supabase migration history identifies migrations by version, so the colliding versions cannot safely represent separate migrations in one combined migration sequence.

| Version prefix | PR #4 file | PR #7 file |
|---|---|---|
| `20261223130000` | `profiles_auth_user_cascade.sql` | `private_account_visibility.sql` |
| `20261223160000` | `media_upload_reservations.sql` | `profile_accent_preference.sql` |

PR #7 also has an internal collision:

| Version prefix | PR #7 file A | PR #7 file B |
|---|---|---|
| `20261223180000` | `profile_trust_badges.sql` | `profile_website_url.sql` |

Before any migration is considered for application:
1. Assign a unique version to every migration across the combined rollout.
2. Preserve explicit dependency order, not merely filename sort order.
3. Remove or revise PR #4's redundant profile cascade migration.
4. Exclude the deferred trust-badge migration from the current rollout.
5. Re-check every Edge Function and frontend dependency against the resulting migration sequence.
6. Review the final SQL as a single ordered plan against the current live migration history.

Do not resolve collisions by applying migrations in arbitrary order or by relying on a local migration list that differs from production.

## 7. Adjustments to the proposed private-media schema

The logical data model remains a valid separate domain, with these clarifications:

1. **Reuse Auth identity and profiles only.** Every new owner/member/viewer relation should reference the existing canonical Auth/profile ID.
2. **Do not reuse posts for videos.** Creator-library video rows and View Once clips remain separate from the photo feed.
3. **Do not reuse the existing photo signed-URL flow.** The proposed View Once design requires viewer-bound authorization and no reusable signed URL.
4. **Do not assume `media_objects` is a safe universal video registry.** It currently serves the existing photo media path and its cleanup policies/RPCs. A shared asset registry would need a separate lifecycle, authorization and cleanup review before adoption.
5. **Keep Telegram origin records server-only.** Do not place Telegram credentials or raw origin identifiers in `storage_connections` or any client-readable table.
6. **Keep the entitlement domain provider-neutral for now.** The eventual creator-specific entitlement must be checked on every protected request, but no payment tables or activation workflow are part of this phase.
7. **Keep View Once privacy independent from profile privacy.** Profile visibility is not sufficient to authorize ephemeral media claims.

## 8. Current blockers and required order

| Order | Required work | Current state |
|---|---|---|
| 1 | Review/fix PR #4 duplicate profile FK and validate media cleanup/account deletion function changes | Not resolved |
| 2 | Resolve all migration version collisions across PR #4 and PR #7 | Not resolved |
| 3 | Keep PR #7 trust-badge migration deferred | Required scope boundary |
| 4 | Review profile privacy helper and media URL behavior before relying on it | Staged only |
| 5 | Finalize View Once and creator-library physical schema/RLS after the media threat model and authorization contract | Design stage |
| 6 | Obtain separate authorization for a media proof of concept | Not authorized |
| 7 | Reopen tests only when the owner explicitly requests it | Testing postponed |
| 8 | Implement payments, creator earnings, credits, wallets and payouts only in the final business-systems phase | Deferred |

## 9. What this inspection did not do

- No SQL writes or schema migrations.
- No Storage bucket creation or policy changes.
- No Edge Function deployment or edits.
- No Telegram bot setup, media worker or gateway deployment.
- No tests or media proof of concept.
- No PR merge, rebase, branch rewrite or production deployment.
- No payment, checkout, credits, wallet, earnings or payout work.

PR #4, PR #6 and PR #7 remain separate draft workstreams. This document does not authorize merging them.

## 10. Next safe step

Prepare a migration dependency and release-order plan for the existing PR #4 and PR #7 drafts, identifying exact file renumbering, the redundant FK removal, deferred badge exclusion and function/frontend prerequisites. Keep it as documentation until the owner separately authorizes code changes or migration preparation.


## 11. RLS and grants reconciliation — read-only inspection (2026-12-23)

The current role/grant/RLS findings and proposed per-relation policy matrix are documented in [Private Media — RLS and Authorization Policy Matrix](private-media-authorization-matrix.md). Key live findings:

- All 13 inspected application tables across `public` and `private` have RLS enabled; none currently has FORCE RLS.
- `public.post_feed` and `public.profile_boost_totals` both have `security_invoker=true`.
- `authenticated` currently has USAGE on the `private` schema, while `anon` does not. `private.account_boost_totals` has an authenticated SELECT policy using `true`; this existing boost behavior is outside the new private-media scope.
- Existing `public` application relations retain client-role `TRUNCATE`, `TRIGGER` and/or `REFERENCES` grants. RLS does not constrain TRUNCATE. Review separately; no bulk revocation was performed.
- Current Storage buckets remain image-only `private-media` (private, 50 MiB) and public `profile-avatars` (5 MiB). No video buckets or private-media policies were created.
- The existing `private` schema includes security-definer functions with client-role EXECUTE privilege inherited from grants; inspect schema exposure and function privileges before reuse. No function was changed.

This inspection was read-only. Do not interpret the existing photo-media policies as sufficient for View Once claims or Creator Library membership. New private-media relations require explicit least-privilege grants and their own RLS/API/Storage authorization design.


### Dedicated private-media schema decision

The new private-media relations should use a dedicated non-exposed schema named `private_media`, not the existing `private` schema by default. The live `private` schema already grants USAGE to `authenticated` for existing application functionality. Do not revoke or alter that existing grant as part of private-media work. Keep the new `private_media` schema unexposed and with no `anon` or `authenticated` USAGE/table grants; grant only the minimum required server-side roles. This isolates the new media control plane without breaking the current boost implementation.
