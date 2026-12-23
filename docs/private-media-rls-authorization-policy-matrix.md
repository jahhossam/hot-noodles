# Hot-noodles Private Media — RLS and Authorization Policy Matrix

**Status:** Proposed security contract; documentation only. No SQL, grants, RLS policies, Storage policies or production settings are changed.  
**Inspection date:** 2026-12-23  
**Live project inspected:** `uqtrujlkxkvercdcdwml` (read-only)  
**Related:** [Private Media Logical Data Model](private-media-logical-data-model.md), [Live Schema Reconciliation](private-media-live-schema-reconciliation.md), [Private Media Security Threat Model](private-media-security-threat-model.md), [Supabase Storage Architecture](private-media-supabase-storage-architecture.md).

> Supabase private Storage is the approved initial provider for View Once and Creator Library. Telegram hosting and Telegram-specific origin, bucket, adapter and policy designs are superseded. View Once claims remain independent from Creator Library membership. This matrix does not authorize implementation or production changes.

## 1. Purpose and security boundary

This document defines the proposed database grants, RLS behavior, API authorization and Storage access for the new private-media domains. It distinguishes four controls that must not be conflated:

1. **Schema exposure:** whether a schema is exposed through Supabase Data API / PostgREST / GraphQL.
2. **SQL privileges:** whether a database role has schema usage and table/function privileges.
3. **RLS:** which rows are visible or writable after the role has the required SQL privilege.
4. **Application authorization:** current entitlement, ownership, moderation, session, asset state and per-request media delivery checks.

A table is not secure merely because RLS is enabled. A policy does not revoke SQL grants. A private schema name does not by itself prevent SQL access. A signed or opaque URL is not a substitute for entitlement checks.

The proposed design keeps all private-media control-plane relations in a non-exposed `private` schema, with no direct `anon` or ordinary `authenticated` table grants. The React client calls authenticated application APIs. The API and gateway enforce resource-level authorization and use narrowly scoped server-side database/storage access.

If a later decision requires exposing a safe read projection, expose only that projection, with explicit column/grant review and RLS/security-invoker behavior. Do not expose the underlying object registry, jobs, outbox, grants, moderation evidence or worker state.

## 2. Live schema baseline — read-only inspection

The following observations are from the connected Hot-noodles project on 2026-12-23. They are not proposed changes.

### 2.1 Existing application relations

- 13 existing application tables were found across `public` and `private`; all 13 have RLS enabled.
- None of those tables currently has FORCE ROW LEVEL SECURITY enabled.
- The existing application tables include `profiles`, `rooms`, `posts`, `media_objects`, `storage_connections`, `follows`, `likes`, `comments`, `bookmarks`, `post_unlocks`, `boost_contributions`, `notifications` and `private.account_boost_totals`.
- No View Once or Creator Library tables, creator memberships, video assets, processing jobs, moderation records, playback sessions or download grants exist in the live schema.
- Existing profile identity continues to use `auth.users.id` through `public.profiles.id`; do not create a parallel identity.

### 2.2 Existing views

The two current public views, `public.post_feed` and `public.profile_boost_totals`, were inspected and both have `security_invoker=true` in their relation options. Preserve that property if they are changed. Any new view must be explicitly reviewed; views must not silently bypass the underlying table RLS.

### 2.3 Existing private-schema exposure

The current `private` schema reports:
- `anon`: no schema USAGE.
- `authenticated`: schema USAGE is granted.
- `private.account_boost_totals`: RLS enabled, with an authenticated SELECT policy using `true`.

Therefore, the schema name `private` is not currently a sufficient boundary against authenticated SQL access. New private-media tables must have explicit client-role grants revoked, and the schema exposure/grants must be reviewed before relying on it as a server-only boundary. This document does not change existing boost behavior.

### 2.4 Existing client-role table grants

Read-only inspection found that many existing `public` application tables grant `TRUNCATE`, `TRIGGER` and/or `REFERENCES` to `anon` and/or `authenticated`, in addition to the row-level operations used by the app.

RLS does not filter `TRUNCATE`, and does not replace SQL privilege control. These grants are a separate hardening item for the existing application schema. Do not mass-revoke them in this private-media design: assess the current React client, RPCs, triggers and migration dependencies first, then prepare a separate reviewed change. The private-media tables defined below must not inherit these broad client grants.

### 2.5 Existing Storage

Live buckets:
- `private-media`: private, 50 MiB limit, image MIME types only.
- `profile-avatars`: public, 5 MiB limit.

There is no dedicated View Once or Creator Library bucket. Do not change or reuse either existing bucket for video. Separate private buckets are planned, but their names, limits and policies remain uncreated and unapproved.

### 2.6 Existing policy/function observations

Existing policies are domain-specific across the current photo/social tables. They are not reusable as creator membership or View Once claim policies.

The inspection also found security-definer functions in the existing `private` schema with function EXECUTE privilege inherited by `anon` and/or `authenticated`. Because the schema itself is not exposed as a public API schema and anonymous schema USAGE is absent, this observation is not by itself proof of an exploitable endpoint. Before adding any new function, explicitly inspect schema exposure, schema USAGE, function EXECUTE grants, owner, `search_path`, argument validation and the function's RLS bypass behavior. Do not copy the existing pattern by default.

## 3. Roles and trust levels

| Principal | Intended authority |
|---|---|
| `anon` | No direct access to private-media control-plane tables, functions or private Storage objects. Public creator offer/profile fields are returned by an intentionally public API projection only. |
| `authenticated` | May request owner/member/viewer operations through the API. No direct writes to private-media control-plane tables. |
| Creator owner | Resource-scoped authority verified by the API against canonical Auth identity and ownership rows. Not a database role or trusted client claim. |
| Active creator member | Read access to published catalogue/thumbnail/playback only for the exact creator with current entitlement. Not a database role. |
| View Once viewer | Access to the exact active clip claim for their own Auth user ID and current claim generation. Not a database role. |
| Moderator | Explicit staff authorization from a server-controlled role source; case-scoped access and immutable audit. Never inferred from `user_metadata`. |
| API/gateway service | Server-only application identity; performs authorization before reads/writes and every media request. |
| Processing worker | Narrow service identity for leased jobs and specific private objects; no general user-facing API privileges. |
| Outbox dispatcher | Can claim/mark outbox events and publish minimal job envelopes; cannot read media bytes or moderation evidence unless separately required. |
| Cleanup worker | Can process deletion/reconciliation jobs; cannot publish or broaden access. |
| Supabase `service_role` | Highly privileged bypass-RLS key. Use only server-side if unavoidable; do not give it to the browser, worker environment without need, logs or queue payloads. Prefer narrower custom database roles where operationally feasible. |

A client-supplied `is_owner`, `is_member`, `moderator`, `creator_id`, `viewer_id`, `approved` or `published` value is never authority. Derive the user ID from the verified JWT and load the current resource state.

## 4. Proposed relation-level policy matrix

**Default for every relation below:** place it in the non-exposed `private` schema; enable RLS; do not grant `anon` or ordinary `authenticated` direct table privileges; do not expose it in Data API schemas; no client-side INSERT/UPDATE/DELETE. Application operations go through authenticated server APIs. RLS is defense in depth for any server role that does not bypass it.

| Relation family | Anonymous | Authenticated client | Owner/member/reviewer | API / gateway | Worker / dispatcher |
|---|---|---|---|---|---|
| `creator_libraries` | No direct SQL | No direct SQL | Owner can manage via API; public offer projection only via API; members see no private settings | Read/write after owner or public-field policy check | No routine access |
| `creator_library_videos` | No direct SQL | No direct SQL | Owner manages own catalogue via API; active member reads published metadata via API; unpublished/removed items denied | Enforces owner or exact creator entitlement and publication/restriction state | Processing worker reads only the asset/video metadata required for its job |
| `creator_media_assets` | Deny | Deny | Owner receives safe status projection only; no direct row writes | Trusted lifecycle transitions only | Read/update current leased asset attempt with fencing/version check |
| `creator_media_outputs` | Deny | Deny | No direct object references or storage keys | Selects verified output only after all gates | Create/verify outputs for current job only |
| `private_media_objects` | Deny | Deny | No direct access | Resolves opaque internal refs; never returns bucket/key | Access only exact job-scoped objects |
| `creator_upload_sessions` | Deny | No direct table writes; owner sees safe status via API | Creator may reserve, finalize or cancel only own session through API | Binds Auth user, creator, video, asset version, expiry and idempotency | Reads upload metadata needed for accepted job; no arbitrary session takeover |
| `creator_upload_parts` | Deny | No direct table writes | Owner upload path only through constrained upload API/token | Verifies part/session binding and exact ranges | Reads completed immutable source only |
| `private_media_jobs` | Deny | Deny | Creator receives sanitized processing status only | Creates/cancels through trusted transitions | Claim/heartbeat/complete only current leased job with fencing generation |
| `private_media_job_attempts` | Deny | Deny | No raw attempts or internal diagnostics | Sanitized status projection only | Append attempt records for own job execution |
| `private_media_outbox` | Deny | Deny | Deny | Inserts event in same transaction as state change | Dispatcher claims and marks dispatch state only |
| `creator_media_reviews` | Deny | Deny | Creator sees safe outcome/message only; cannot read reviewer notes or reporter identity | Creates review item after technical gates; applies reviewer decision after server-side role/case check | May enqueue review after processing; cannot approve |
| `creator_media_restrictions` | Deny | Deny | Owner sees allowed status/reason summary only | Applies authorized restriction/removal; checks every access | Reads restriction state; cannot remove or override it |
| `creator_memberships / entitlements` | Deny | No direct reads/writes | Member sees own safe status via API; creator gets only allowed aggregate/management fields | Activates/changes only through approved server-side entitlement workflow; no payment system now | Read-only entitlement check if needed; cannot mint entitlements |
| `creator_playback_sessions` | Deny | Deny | Viewer can create/close own session via API; creator cannot inspect unrelated viewer sessions | Creates, renews, revokes and validates viewer/asset-bound session | No routine access |
| `creator_download_grants` | Deny | Deny | Member may request a grant via API only if current entitlement and per-video setting allow | Issues/revokes and rechecks every request | No routine access |
| `private_media_access_events` | Deny | Deny | Creator receives narrowly filtered own-resource audit projection if product policy permits; never raw cross-creator events | Append-only server-written events; no client update/delete | Append only for authorized event types |
| `status_cubes / status_clips` | No direct SQL | No direct SQL | Owner manages own clips via API; viewers receive only eligible rail/clip metadata | Enforces owner, publication, 6-clip cap, 10-second duration and per-clip 12-hour expiry | May process media only; cannot alter claims |
| `status_view_claims / status_view_events` | Deny | No direct SQL writes | Viewer receives own claim state through API; owner cannot read/alter another viewer's claim | Atomic claim, lease/fencing, accepted completion and event append | No authority to complete a viewer claim |
| `status_replies` | Deny | No direct SQL | Sender and status owner only, through API; no other viewer access | Enforces recipient, sender, block and rate-limit rules | No routine access |
| Moderation reports/evidence | Deny | Reporter sees only own sanitized report status via API | Creator cannot discover reporter identity or confidential evidence | Creates and routes case; reviewer authorization and audit | No routine access unless a specific scanning job is authorized |

### 4.1 Read projection rules

Public creator profile/offer information is not the same thing as the protected catalogue. If a public creator page is required:
- return only explicitly approved public fields;
- do not return catalogue titles, descriptions, duration, counts, posters, object IDs, membership lists, moderation state or private settings before entitlement;
- use a narrowly scoped API response or a reviewed `security_invoker=true` view;
- do not create a `SECURITY DEFINER` view/function merely to bypass RLS;
- test anonymous and authenticated behavior separately when testing is reopened.

The Creator Library owner may see their own private catalogue and safe processing state, but owner preview of protected playback remains a separate explicit policy decision. Do not infer it from ownership.

### 4.2 No client-side state transitions

Clients may request an operation, but cannot directly set:
- asset validation, processing or moderation state;
- job state, lease owner, fencing generation or retry count;
- object provider, bucket, key, checksum or byte size;
- membership entitlement status or expiry;
- publication/removal state;
- View Once claim generation or completion;
- download grant state;
- audit events or reviewer identity.

These fields are written only by the server-side operation responsible for the transition.

## 5. Proposed SQL grants and RLS posture

This is a privilege design, not executable migration SQL.

### 5.1 Schema and table grants

For the new `private` control-plane schema:
- Do not grant schema USAGE to `anon`.
- Do not grant schema USAGE to `authenticated` for private-media relations.
- Revoke any default table privileges from `anon` and `authenticated` on every new private-media relation.
- Do not grant client `TRUNCATE`, `TRIGGER`, `REFERENCES`, `TRUNCATE` or table-level mutation privileges.
- Do not add the schema to exposed Data API schemas.
- Grant only the minimum required operations to dedicated API/worker roles.
- Do not rely on RLS to constrain `TRUNCATE`, DDL, trigger creation or schema privileges.
- Review default privileges for the object-creating role so future tables do not silently acquire client grants.

If an API role needs direct SQL access, grant it relation-by-relation and use RLS where that role does not bypass RLS. Separate worker, dispatcher, cleanup and moderator responsibilities where feasible rather than using one universal privileged credential.

### 5.2 RLS posture

- Enable RLS on every new private-media table.
- Consider FORCE ROW LEVEL SECURITY for tables accessed by non-owner service roles, after confirming owner/migration/worker behavior. FORCE is defense in depth, not a replacement for least-privilege grants.
- For ordinary client roles, the preferred policy is **no direct grant**, not a permissive policy with `USING (true)`.
- For a custom server role that is subject to RLS, define explicit operation policies scoped to the exact resource and job state.
- Keep write operations narrow; use separate INSERT, SELECT, UPDATE and DELETE policies where direct SQL is justified.
- UPDATE must have both `USING` and `WITH CHECK`; SELECT visibility must support intended UPDATE behavior.
- Use `(select auth.uid())` for Auth identity predicates where appropriate. Never use user-editable `raw_user_meta_data` / `user_metadata` to authorize staff, ownership or membership.
- Avoid broad `FOR ALL` policies that obscure operation boundaries.
- Any `SECURITY DEFINER` function must be exceptional, in a non-exposed schema, with fixed safe `search_path`, explicit caller authorization, validated arguments, minimal owner privileges and explicit EXECUTE grants; revoke default PUBLIC EXECUTE. Prefer `SECURITY INVOKER`.

### 5.3 Views and functions

- Every new view must be reviewed for its owner/security context. Use `security_invoker=true` where a view is intended to preserve caller RLS.
- Do not expose a view that selects from internal tables unless the projection and grants are reviewed.
- Do not place a new function in `public` by default.
- Check schema USAGE and function EXECUTE grants separately; hiding a function from the client UI does not secure it.
- Never trust an ID argument without checking that the authenticated caller may access the referenced row.

## 6. Storage object authorization matrix

Two new private buckets are planned, one for View Once and one for Creator Library. Exact bucket names and configuration remain unapproved.

| Operation | `anon` | `authenticated` client | Server API / gateway | Processing / cleanup worker |
|---|---|---|---|---|
| List bucket or objects | Deny | Deny | Only required internal inventory | Only exact job/cleanup scope |
| Read quarantine original | Deny | Deny | No ordinary client read | Processing worker only |
| Upload quarantine bytes | Deny | No broad bucket write; if direct upload is selected, use a narrowly scoped short-lived upload grant bound to one session and exact object | Creates session and validates finalization | No client upload role |
| Read processed playback object | Deny | Deny direct Storage reads | Gateway fetches after authorization | Processing/verification worker only |
| Read poster/thumbnail object | Deny | Deny direct Storage reads | Thumbnail endpoint rechecks entitlement and publication | Worker creates; cleanup removes |
| Overwrite/move arbitrary object | Deny | Deny | Server-controlled adapter only | Exact job-owned output only |
| Delete object | Deny | Deny | Schedules authorized removal | Cleanup worker only after retention/legal-hold check |
| Read View Once bytes | Deny | Deny direct Storage reads | View Once gateway validates exact claim on every request | No routine access after processing |
| Read Creator Library bytes | Deny | Deny direct Storage reads | Gateway validates current creator entitlement and playback session on every request | No routine access after processing |

Storage policy requirements:
- Keep both future video buckets private.
- Do not reuse the existing image-only `private-media` or public `profile-avatars` bucket.
- No public object read policy for either private-media bucket.
- No client list permission.
- If temporary direct-to-Storage upload is selected, constrain upload to one opaque quarantine object path generated by the server, one owner/session, one operation and a short expiry; never allow arbitrary overwrite or read. Otherwise proxy upload through the API.
- Playback, thumbnail and download bytes flow through the authenticated gateway, not a reusable signed URL.
- Reauthorize every GET, HEAD, Range and retry request at the application gateway. Storage RLS alone cannot express the full current membership/session/claim lifecycle.
- Service-role or Storage secret credentials stay server-side.
- Do not log upload tokens, signed URLs, object keys or media bytes.

## 7. Domain-specific authorization predicates

### Creator Library catalogue and playback

Allow protected catalogue metadata only when:
1. JWT is valid and account is not restricted.
2. The requested creator/library is active and not restricted.
3. Caller is the owner, or has a current active entitlement for this exact creator.
4. The video is published, not removed, not held and has a verified current output.
5. No moderation restriction or legal/safety hold blocks delivery.

For every playback/Range request, additionally require a current viewer-bound playback session bound to the exact creator, video and asset version. Re-check entitlement and asset state on every request. Downloads require a separate grant and the creator's per-video download setting to remain enabled.

### View Once

Allow clip bytes only when:
1. JWT is valid and account/privacy eligibility passes.
2. Clip is published, not removed and not expired.
3. Viewer has the exact current claim generation.
4. The claim has not been completed or revoked.
5. Request is for the exact clip and current session/claim.

Metadata fetch, rendering, preloading, buffering or interrupted playback must not consume a view. Only the server-accepted completion transition consumes the viewer's clip. A new clip does not reset an older clip's twelve-hour expiry. No download route exists.

### Private owner-directed replies

Only the status owner and the sender may read a reply. The sender may create a reply only after valid viewer eligibility and block/rate-limit checks. No other viewer or follower gains access. No group or chatroom model is introduced.

### Moderation

Moderator access requires an explicit server-controlled staff identity and case assignment/scope. Creators may receive a safe decision and creator-facing message, but not reporter identity, private evidence, internal notes or other users' cases. Moderators cannot use ordinary creator/member APIs to gain broad media access. Review playback is a separate audited, purpose-bound path.

## 8. Existing live-schema hardening items — separate change control

The live inspection found the following items to review separately; none is modified by this document:

1. **Broad client table privileges:** existing `public` application tables have residual `TRUNCATE`, `TRIGGER` and/or `REFERENCES` grants for client roles. Review and remove only after confirming all app/RPC/trigger dependencies. RLS does not constrain TRUNCATE.
2. **Private schema usage:** `authenticated` currently has USAGE on `private`; new private-media tables must not rely on schema naming alone.
3. **Existing private security-definer functions:** inspect schema exposure, function grants, fixed search paths, argument validation and bypass behavior before any reuse or new caller path.
4. **Public views:** preserve `security_invoker=true` on current `post_feed` and `profile_boost_totals`; verify every new view.
5. **Storage policies:** current `private-media` policies serve the existing photo path. Do not loosen them or add video reads to that bucket as a shortcut.

Any hardening of existing photo/social tables must be a separate, reviewed PR/migration with dependency analysis. This private-media plan must not silently change current feed, post, profile, boost or notification behavior.

## 9. Implementation and verification gates

Before any SQL is written:
1. Confirm the exact exposed schemas and Data API configuration for the project.
2. Decide whether API, gateway, worker and dispatcher use separate custom roles or a reviewed server-only service-role boundary.
3. Confirm whether uploads are proxied or use short-lived scoped upload grants.
4. Finalize owner/member/moderator operations and public metadata fields.
5. Reconcile all foreign keys and delete behavior with the existing schema and staged PRs.
6. Prepare explicit grants, RLS, Storage policy and function privilege matrices for each migration.
7. Review SECURITY DEFINER usage, views, default privileges, schema USAGE and function EXECUTE.
8. Obtain separate approval for an isolated environment and cost ceiling.

When the owner explicitly reopens testing, the RLS test suite must cover anon, authenticated owner, authenticated non-owner, active member, expired/suspended/revoked member, status owner, valid/stale/completed View Once viewer, moderator, worker and unauthorized service identities. Test SELECT, INSERT, UPDATE, DELETE, function EXECUTE, schema access, Storage list/read/upload/update/delete and every GET/HEAD/Range gateway request. Include cross-creator and stale-worker cases.

Supabase guidance requires grants and policies to be reviewed together; new public tables are no longer automatically exposed to the Data API by default across existing projects as of 2026-10-30, but explicit grants and schema exposure still need verification for this project's actual configuration. See the official [RLS guide](https://supabase.com/docs/guides/database/postgres/row-level-security) and [Data API exposure breaking change](https://supabase.com/changelog?types=breaking-change).

## 10. Change control and next step

- This document is design-only.
- No SQL, migrations, grants, schema exposure, RLS, Storage policies or bucket settings were changed.
- No worker, gateway, Edge Function or client code was changed.
- No tests or PoC were run.
- No PR was merged and no production deployment was performed.
- Testing remains postponed until the owner explicitly reopens it.

**Next safe step:** convert this matrix into a proposed migration-by-migration RLS/grant implementation sequence, including a clear boundary between new private-media tables and separate hardening of existing photo/social tables. Keep it documentation-only until separately authorized.
