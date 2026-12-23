# PR #4 / PR #7 — Isolated Validation Runbook

**Status:** Database-only validation executed against approved `peopleknow`; React/browser and Edge Function validation remain outstanding  
**Date:** 2026-12-23  
**Integration branch:** `integration/pr4-pr7-reconciled`  
**Current integration source HEAD after validation fixes:** `47b4d0d85d0cf7df146f368efeafdf16cac33d5f`  
**Scope:** Validate the combined PR #4 / PR #7 database and React changes after the owner explicitly reopens testing and an isolated environment is approved.

## 1. Hard stop conditions

Do not start validation unless all of the following are true:

1. The owner explicitly says testing is reopened.
2. A dedicated isolated Supabase project or otherwise explicitly approved isolated database is identified.
3. The owner confirms the intended Supabase organization/project and accepts any quoted cost. Current budget is USD 0; any nonzero quote is a stop.
4. The target project identity is re-checked immediately before the first command/query.
5. The exact integration commit and migration file set are frozen for the validation run.

Never use the live Hot-noodles project (`uqtrujlkxkvercdcdwml`) for destructive migration tests, synthetic accounts, media fixtures, Storage uploads or policy experiments. Do not repurpose the separate `peopleknow` project without an explicit suitability review and owner approval. Do not create a Supabase branch: it can incur hourly compute charges and is not assumed free.

## 2. Preflight — read-only

Record the following before any test:

- Supabase project name, project ref, organization, region and status.
- Explicit confirmation that the project is isolated and contains no production users or production media.
- Current migration history and latest applied version.
- Integration Git commit SHA and the exact ordered list of migration filenames/SHA values.
- Edge Function deployment state (do not deploy during migration validation).
- Storage bucket inventory (do not create or upload during SQL-only validation).

Abort if the target project ref equals the live Hot-noodles project ref, if project identity is ambiguous, if the database is not healthy, or if any cost is not approved.

## 3. Migration validation sequence

Run only against the approved isolated database.

1. Capture a baseline schema/migration inventory.
2. Apply the exact 15 staged migrations in filename order, one at a time, recording duration and full error output.
3. Stop on the first failure. Do not skip, reorder, edit in place or continue with dependent migrations after a failure.
4. Verify the resulting migration history has each expected version exactly once.
5. Inspect created/altered tables, constraints, indexes, triggers, views and function signatures.
6. Inspect RLS enabled state and every policy's command, role, USING and WITH CHECK predicates.
7. Inspect table ACLs, schema USAGE, function EXECUTE grants, function owner and SECURITY DEFINER/search_path settings.
8. Verify that the profile boost totals view retains `security_invoker=true`.
9. Verify follow-request RPCs remain unavailable until `private.account_can_write` exists and are granted only to the intended role afterward.
10. Verify all user-invoked write RPCs reject writes for deletion-locked accounts.
11. Verify Storage bucket and object policies for `profile-banners`, including owner-prefix checks and private visibility.
12. Verify the existing validated `profiles_id_fkey` is not duplicated by a new migration.

No production migration is part of this runbook.

## 4. Required database authorization scenarios

Use synthetic users only. Verify both allowed and denied cases:

- Public profile versus private profile visibility.
- Follow request creation, approval, decline and cancellation.
- Non-follower access to private profile content is denied.
- Owner and permitted follower reads follow the documented visibility rules.
- Featured-post, collection, social-link and bio-highlight reads respect profile visibility.
- Each of the 18 user-facing write RPCs rejects a caller whose account is deletion-locked.
- A caller cannot mutate another user's profile-owned resources by changing IDs.
- Anonymous role cannot invoke authenticated-only write functions or the boost implementation.
- Anonymous feed/boost-total access matches the explicitly approved visibility model.
- New tables do not expose TRUNCATE, TRIGGER or REFERENCES privileges to client roles.
- Account-deletion lock restrictive policies compose with existing permissive policies.
- Profile-banner object reads obey owner/profile audience rules; upload paths cannot cross owner prefixes.
- Function EXECUTE grants expose only intended RPCs.

Record expected result, actual result, SQL role/JWT context and evidence for every scenario.

## 5. React integration validation — only after test reopening

Use a separate test account and test project configuration. Validate:

- App loads and account menu/navigation remains functional.
- Profile settings save and reload theme, accent and accessibility preferences.
- Private-account toggle and follow-request lifecycle.
- Featured posts, reorder and bulk unfeature.
- Profile collections and collection post ordering.
- Social links and bio highlights.
- Profile website URL and banner upload/preview.
- Member profile displays the correct public/private feature set.
- Banner URLs use 300-second expiry and refresh before expiry while the relevant view remains active.
- Feed, Discover, PhotoViewer and existing community interactions remain intact.
- Account deletion UI and cleanup flow remain correctly gated; do not invoke destructive account deletion against any real account.

No test result may be reported as passing until actually executed and observed.

## 6. Edge Function validation — separate release gate

Do not deploy functions as part of migration validation. After SQL validation succeeds and the owner separately authorizes function testing:

- Validate deletion lease renewal and fencing at every destructive batch boundary.
- Verify profile-banners is included in the deletion inventory.
- Verify upload reservations and account-deletion lock ordering.
- Verify media cleanup claim/retry behavior.
- Verify service-role-only RPCs cannot be called by anon/authenticated.
- Verify no service-role key or privileged secret reaches the browser.

## 7. Evidence and reporting

For each run, record:

- Exact Git commit and migration filenames.
- Target isolated project ref (never secrets).
- Start/end timestamps and migration durations.
- Each scenario's expected and actual result.
- SQL errors, browser console errors and network failures.
- Any deviation, fix commit and rerun evidence.

A failed migration or authorization scenario blocks release. Do not merge PR #4 or PR #7, open the integration PR, deploy Edge Functions or apply anything to production as a consequence of a passing isolated run; those remain separate explicit owner decisions.

## 8. Current readiness

| Item | State |
|---|---|
| Migration collisions and dependency order reconciled | Complete |
| Integration source remediation | Updated with defects found during validation; unmerged |
| Schema-only baseline in isolated `peopleknow` | Complete; no production rows copied |
| Isolated project approval/cost | Owner-approved existing project; no new project/branch or paid resource |
| Testing explicitly reopened | Yes |
| 15 staged SQL migrations | Applied successfully in documented order |
| Database authorization checks | Executed; see `docs/pr4-pr7-peopleknow-validation-report.md` |
| Private profile/follow lifecycle checks | Executed; passed after policy fix |
| Account-deletion/media cleanup checks | Executed; passed |
| React functional/build validation | Not run; current workflow requires a PR to `main`, and no integration PR was opened |
| Edge Function validation | Not run; no functions deployed |
| Outstanding security note | `private.media_upload_reservations` RLS disabled; client table privileges revoked; hardening SQL documented, not applied |
| Merge/deploy/production changes | Not authorized |
