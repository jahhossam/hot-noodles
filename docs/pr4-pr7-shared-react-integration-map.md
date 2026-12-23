# PR #4 + PR #7 — Shared React File Integration Map

**Status:** A draft integration branch has been prepared from the current PR #4 and PR #7 heads. Four React conflicts were manually reconciled and four shared files merged automatically. No PR #4/#7 merge, integration PR, production deployment or database change was performed. The integration branch has not been built or tested.

## Why a single integration review is required

PR #4 adds community data efficiency, resilient feed pagination, media loading/cleanup and account deletion. PR #7 adds the account/settings route, profile controls, privacy-aware discovery, profile customization and accessibility preferences. Both branches started from the same main commit, but they modify eight of the same React files. Their changes are complementary in several places and cannot be safely resolved by choosing one branch wholesale.

## Eight shared files and required combined behavior

| Shared file | PR #4 contribution | PR #7 contribution | Required integration |
|---|---|---|---|
| `react/src/App.jsx` | Media-cleanup queue, feed freshness refresh, deduplicated paginated data, load-more retry/error handling | Settings route, route-aware data query suppression, profile Escape behavior, settings navigation and page rendering | Keep both route model and cleanup queue. Keep PR #4's memoized/deduplicated data and refresh/retry callbacks. Suppress community queries on the settings route without changing the hook call order. Preserve settings and profile route navigation. Pass cleanup queue into community actions. |
| `react/src/components/MemberProfileModal.jsx` | Near-viewport signed-media request, thumbnail-first loading, original-image fallback and failure state | Full profile experience: searchable/filterable/sortable moments, featured posts, collection/gallery management, social links, bio highlights and profile interactions | Preserve the full PR #7 profile feature set while incorporating PR #4's near-viewport loading and thumbnail/original fallback into its moment card. Keep all owner-only mutation controls behind existing owner checks. No trust-badge UI or query should return. |
| `react/src/components/PhotoViewer.jsx` | Original-image load state, one-time signed-URL refresh after expiry, clear failure state | Multi-photo navigation, keyboard arrows, touch swipe, navigation loading/error states, optional footer and download confirmation | Combine image URL refresh/error handling with multi-photo navigation. Reset refresh state when the active image/media ID changes. Ensure navigation cannot leave stale image state attached to the next photo. Keep existing download permission behavior. |
| `react/src/components/ProfileSettingsModal.jsx` | Account deletion panel and separate destructive-action flow | Website URL, social links, bio highlights, profile banner, completion indicators and associated loading/save behavior | Retain PR #7's complete profile editor and add PR #4's account-deletion panel as a distinct section. Do not mix account deletion into ordinary profile-save mutation. |
| `react/src/feed.css` | Stable 4:3 media stage, skeleton/thumbnail/original layering, reduced-motion handling, freshness notice and content-visibility | Font-scale-aware typography across feed components | Apply PR #7 font scaling to PR #4's resulting selectors, preserving media layers, intrinsic sizing, loading states and reduced-motion rules. Avoid duplicate or contradictory `.post-media` / `.post-image` declarations. |
| `react/src/hooks/useCommunityData.js` | Bounded following-ID pagination, batched owner queries, globally sorted/deduplicated feed, page-scoped interaction queries and explicit first-page refresh | Adds `is_private` to the Discover people projection | Keep the complete PR #4 query/pagination implementation and add `is_private` to the profile projection used by Discover. Verify private-account filtering is enforced by RLS and not inferred solely from client data. |
| `react/src/pages/DiscoverPage.jsx` | Stops observer retries on pagination error; accessible retry control | Replaces Follow with “Private · View profile” for private non-followed accounts | Keep both: private-account CTA logic and the retryable pagination footer. Preserve profile navigation and ensure the retry action remains available after a failed page fetch. |
| `react/src/styles.css` | Upload resume/progress UI, photo viewer loading/error states, account-deletion styles | Base style/font-scale adjustments | Preserve PR #4 upload and deletion styles, and PR #7 typography/theme scaling. Avoid resetting or duplicating global variables already moved into PR #7's theme/surface stylesheets. |

## PR #7-only files to retain

These files do not overlap PR #4 and should be carried into the eventual combined feature branch after their dependencies are reviewed:

- `react/src/app/providers.jsx`
- `react/src/components/AppNavigation.jsx`
- `react/src/hooks/useMemberProfile.js`
- `react/src/main.jsx`
- `react/src/pages/SettingsPage.jsx`
- `react/src/profiles.css`
- `react/src/shell.css`
- `react/src/surfaces.css`
- `react/src/theme.css`

The trust-badge migration and its profile UI dependency have already been removed from PR #7. Do not reintroduce them.

## PR #4-only files to retain

- `react/src/components/AccountDeletionPanel.jsx`
- `react/src/hooks/useMediaCleanupQueue.js`
- `supabase/functions/account-delete/index.ts`
- `supabase/functions/media-cleanup/index.ts`
- `supabase/functions/media-finalize/index.ts`
- `supabase/functions/media-upload-url/index.ts`
- `supabase/functions/media-url/index.ts`
- `supabase/sql/media-cleanup.sql`
- `supabase/sql/media-cleanup-deployment.md`
- `supabase/config.toml`
- The three retained PR #4 database migrations and account-deletion documentation.

These are staged only. No Edge Function or migration is approved for production deployment by this map.

## Migration filename collision resolved; release review still required

PR #4 retains `20261223160000_media_upload_reservations.sql`. PR #7 now uses `20261223164958_profile_accent_preference.sql`, generated by the official Supabase CLI using `supabase migration new profile_accent_preference` in an isolated GitHub Actions runner. The command generated a filename only; it did not connect to or change the live Supabase project.

## Safe integration sequence

1. Migration collision resolved: retain PR #4 upload reservations at `20261223160000` and PR #7 accent preference at CLI-generated `20261223164958`; preserve upload reservations after account-deletion lock.
2. The combined branch has been prepared from PR #4 head `cc3c9db8534d77fc7b36c2465d73bf77c7620ad2` and PR #7 head `87d4eef50ab26cdb908238f04242fece50857244`.
3. Four files required manual conflict resolution: `App.jsx`, `MemberProfileModal.jsx`, `PhotoViewer.jsx`, and `styles.css`. The remaining four shared files merged automatically. All eight still require code review; do not discard either branch's distinct functionality.
4. Carry all non-overlapping files from both branches and confirm imports/routes/assets remain internally consistent.
5. Review the combined diff for accidental unrelated changes, duplicate CSS rules, dead imports, missing props and schema-to-client mismatches.
6. Keep `integration/pr4-pr7-reconciled` as a branch only. Do not open an integration PR yet: existing pull-request workflows automatically start builds and E2E tests, while testing remains closed. Do not merge PR #4, PR #7 or the integration branch.
7. Testing remains closed until the owner explicitly reopens it. No manual build or test was initiated for the integration branch. Note: updating PR #4/#7 earlier triggered existing CI workflows automatically; both build checks succeeded, PR #4 navigation E2E succeeded, and PR #7 navigation E2E failed. Do not rerun or investigate until testing is reopened.

## Current state

- PR #4 and PR #7 remain open, draft and unmerged.
- PR #6 remains open, draft and unmerged.
- Integration branch: `integration/pr4-pr7-reconciled`, current HEAD `9878d43ead3c176cb08d6cff5038d84871a9d930`; primary PR4/PR7 integration merge `523ef0da218e3d9de70d93a3697147629c1d7f29`. The latest PR4 checklist-only correction is included and linked as a second parent. It is a draft branch only; no integration PR has been opened.
- The migration version collision is resolved using the CLI-generated PR #7 filename. Actual execution order places media upload reservations at `20261223160000` before accent preference at `20261223164958`.
- Automated CI caveat: PR #4/#7 updates triggered existing GitHub Actions automatically. PR #4 build and navigation E2E succeeded; PR #7 build succeeded and navigation E2E failed. No manual tests were started, and the failure is not being investigated until testing is reopened.
- No Edge Function deployments, migrations or production changes were performed.


Source-review findings and staged remediation are tracked in [PR #4 / PR #7 integration source review](pr4-pr7-integration-source-review.md). The latest source pass also revoked inherited table privileges on six new tables and delayed follow-request RPC grants until the deletion-lock helper exists. The integration branch remains untested and must not be merged or deployed yet.
