# PR #4 / PR #7 — peopleknow Database Validation Report

**Status:** Database-only isolated validation completed; React/browser and Edge Function validation remain outstanding.  
**Date:** 2026-12-23  
**Test project:** `peopleknow` — `ehnbkcvprcofbjkyerzq` (isolated, eu-north-1)  
**Integration source branch:** `integration/pr4-pr7-reconciled`  
**Integration source HEAD after test fixes:** `47b4d0d85d0cf7df146f368efeafdf16cac33d5f`

## Scope and safety

- The owner explicitly approved using `peopleknow` as the isolated test project.
- The live Hot-noodles project `uqtrujlkxkvercdcdwml` was queried read-only only.
- A schema-only Hot-noodles baseline was reconstructed from live PostgreSQL catalog definitions. No Auth users, profile rows, posts, media rows, Storage objects, secrets or production content were copied.
- All synthetic Auth users and test records were created inside transactions and rolled back.
- The test project contains no Hot-noodles application rows after validation. The four unrelated pre-existing `peopleknow` tables also remain empty.
- No Edge Functions were deployed. No PR was merged. No production migration, policy, bucket or application write was performed.

## Baseline reconciliation

The test project had the Supabase-managed `auth` and `storage` schemas but no Hot-noodles application schema. The baseline was recreated from catalog metadata, then checked against the live project's application objects.

| Object | Live Hot-noodles | peopleknow Hot-noodles copy |
|---|---:|---:|
| Tables | 13 | 13 |
| Columns | 91 | 91 |
| Constraints | 68 | 68 |
| Indexes | 41 | 41 |
| RLS policies | 37 | 37 |
| Triggers, including Auth profile trigger | 11 | 11 |
| Functions | 9 | 9 |
| Views | 2 | 2 |

The test project has 17 total tables because its four unrelated pre-existing tables were retained. All 13 copied Hot-noodles tables were empty.

## Migration application

All 15 reconciled PR #4 / PR #7 migrations applied in the documented filename order. Migration history confirms each migration was recorded once. Two additional test-only reconciliation entries record the schema baseline and ACL reconstruction; two follow-up entries record the tested source fixes.

### Defects found and fixed on the integration branch

1. **Private profile rows remained publicly readable.** The private-account migration changed feed and related content policies but left the original `Profiles are publicly readable` policy in place. The migration now replaces it with a `private.can_view_profile(id)` audience policy.
2. **Featured-post RPC output identifier.** PostgreSQL rejected the unquoted `position` output column in `RETURNS TABLE`. The output column is now quoted in the pin and reorder function signatures and related references.
3. **Featured-post pin runtime ambiguity.** The `pin_profile_post` output variable `post_id` conflicted with an unqualified table column. The lookup now uses an explicit table alias.

These fixes are on the integration branch; no PR was merged.

## Executed database checks

| Area | Result |
|---|---|
| All 18 user-facing write RPCs reject a deletion-locked account | **18/18 passed** |
| Private profile visibility for anonymous and non-following viewers | Passed; no private profile/content rows returned |
| Approved follower visibility for profile, feed, featured posts, collections, social links and bio highlights | Passed |
| Private follow request, approval, decline, retry and cancellation | Passed |
| Direct follow insertion against a private profile | Blocked as expected |
| Featured-post pin positions, reorder, bulk unfeature and visibility RPC | Passed |
| Collection create, add, reorder, cover, update, remove and delete RPCs | Passed |
| Social-link and bio-highlight replacement RPCs | Passed |
| Profile-banner Storage metadata: anonymous/non-follower denial and owner read | Passed |
| Profile-banner upload owner-prefix enforcement | Own prefix allowed; cross-owner prefix denied |
| Account-deletion lock blocks profile-banner uploads | Passed |
| Upload reservation and confirmation | Passed |
| Deletion drain includes confirmed upload reservation | Passed |
| New upload reservation after deletion lock | Denied as expected |
| Media deletion claim for referenced media | Blocked as expected |
| Media deletion claim for unreferenced media | Claimed with lease token |
| Non-ready media cannot be attached to a post | Blocked as expected |
| `post_feed` and `profile_boost_totals` remain `security_invoker=true` | Passed |
| SECURITY DEFINER functions with empty `search_path` | No missing search-path configuration found |
| Existing `profiles(id) -> auth.users(id) ON DELETE CASCADE` FK | Exactly one; no duplicate introduced |
| New-table client `TRUNCATE`, `TRIGGER`, `REFERENCES` privileges | Not granted to anon/authenticated |
| `profile-banners` bucket | Private; 8 MiB limit; JPEG/PNG/WebP/AVIF; no objects uploaded |

## Outstanding security note

`private.media_upload_reservations` has RLS disabled in the staged migration. The test confirmed that anon and authenticated have **no table privileges** on it; only service_role has table privileges, and the reservation RPCs are service-role-only. No direct client access path was found. Supabase's advisor still flags the disabled RLS state as a defense-in-depth issue.

Suggested hardening SQL, **not applied**:

```sql
ALTER TABLE private.media_upload_reservations ENABLE ROW LEVEL SECURITY;
```

This should be reviewed before release. The table is intended to be accessed through service-role-only functions, not directly by clients.

## Not run

- React production build and browser E2E tests. The repository's current UI workflow runs only on pull requests targeting `main`; no integration PR was opened for this validation.
- Real Storage upload/download through the Storage API; banner checks validated the database metadata policies only.
- Edge Function tests or deployments.
- Android/device tests.
- Production migration, merge or deployment.

## Release status

**Database migration validation is not a release approval.** The integration branch remains unmerged and undeployed. React/browser validation, Edge Function validation and the outstanding RLS hardening decision remain separate gates.
