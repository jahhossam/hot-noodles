# Hot-noodles Exclusive-Member Video Library — Membership and Entitlement Lifecycle

**Status:** Proposed business/backend contract; not implemented  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related architecture:** `docs/media-infrastructure-decision.md`  
**Scope:** Memberships that grant access to one creator's persistent private video library  
**Important:** Hot-noodles does not currently have a complete creator-membership billing and entitlement system. This document defines requirements; it does not create payment integrations, tables, RPCs or production changes.

## 1. Product rules

1. A membership is a paid (or explicitly granted) entitlement to one creator's exclusive library, not a follow relationship.
2. Following, liking, commenting, viewing public posts or receiving a creator's View Once status never grants exclusive-member access.
3. Membership is scoped to one creator. A member of Creator A is not automatically a member of Creator B.
4. The creator's private library is separate from ordinary photo feeds and from View Once.
5. A creator may offer one or more membership plans. Plan price, currency, billing interval, trial/promotion policy and benefits must be explicitly configured before checkout is enabled.
6. No plan price, payment provider, billing interval, grace duration or refund policy is assumed by this architecture. These are product/business decisions that must be approved before implementation.
7. The backend is the only authority for membership status. Client-side flags, cached profile fields, hidden buttons and payment screenshots are not proof of entitlement.
8. The system must preserve an auditable payment and entitlement history. Do not overwrite financial events to make a membership appear active.
9. A creator can manage their library and set download permission, but cannot grant paid access by editing a client-side setting.
10. Administrator grants, complimentary memberships, creator compensation and dispute overrides require a future Admin Panel permission model and audit trail. Do not build isolated admin controls in this phase.

## 2. Domain model

The names below are logical entities, not approved physical table names or a migration.

### creator_membership_plans

- `id`, `creator_id`, stable plan identifier and version.
- Display name and benefit description.
- Price in integer minor currency units; currency code.
- Billing interval and interval count (e.g. monthly, annual) once selected.
- Status: draft, active, retired.
- Optional trial/promotion configuration, only if approved.
- Created/updated timestamps.

Plan changes create a new version or effective-dated revision. Never silently rewrite the terms of an existing paid period. Existing members retain their purchased terms until the agreed renewal/change policy applies.

### creator_memberships

One record per member/creator relationship (with a history of periods/events).

- `id`, `creator_id`, `member_id`, `plan_id` and purchased plan version.
- Status: pending_payment, active, cancel_at_period_end, grace_period, past_due, expired, suspended, refunded, disputed or revoked.
- `current_period_start`, `current_period_end`.
- `grace_until`, if applicable.
- `cancel_requested_at`, `cancel_effective_at`.
- `created_at`, `updated_at`.
- Unique active-entitlement constraint or equivalent transactional guard for one member/creator pair, unless a future product decision explicitly supports multiple simultaneous plans.

### membership_payment_events (append-only ledger)

- Internal event ID and provider event/reference ID.
- Membership, creator, member and plan-version references.
- Amount in integer minor units and currency.
- Event type: payment_pending, payment_succeeded, payment_failed, renewal_succeeded, refund_pending, refund_succeeded, dispute_opened, dispute_won, dispute_lost, chargeback or reversal.
- Provider name, idempotency key, verified event timestamp and safe reconciliation metadata.
- Never store full card credentials, payment secrets or unnecessary sensitive provider payloads.
- Provider webhook events must be signature-verified and idempotent. Duplicate delivery must not duplicate a payment or extend the membership twice.

### membership_entitlement_periods

An auditable history of granted access windows:

- Membership ID, creator ID, member ID.
- `starts_at`, `ends_at`, status and source payment/grant reference.
- Plan version and benefit snapshot.
- Revocation/suspension reason code and timestamp where relevant.

Entitlement is computed from server-side periods and membership status. It must not be inferred from the existence of a payment request alone.

### creator_library_videos

- Video ID, creator ID, private Telegram origin reference (server-only).
- Metadata/thumbnail references and publication state.
- Creator-selected download permission.
- Created/published/removed timestamps and retention state.
- Telegram channel/file identifiers and any gateway mapping are server-only secrets/references; never serialize them into profile or API payloads returned to clients.

## 3. Membership state machine

| State | Meaning | Library access |
|---|---|---|
| pending_payment | Checkout started, payment not authoritatively confirmed | No |
| active | A paid/granted entitlement period is currently valid | Yes |
| cancel_at_period_end | Renewal cancelled but paid period has not ended | Yes until period end |
| grace_period | Renewal failed/late; approved grace window remains | Yes until grace deadline |
| past_due | Payment failed and grace window has ended, or payment is overdue | No |
| expired | Entitlement period ended without renewal | No |
| suspended | Temporarily blocked for fraud, safety, or administrator review | No |
| refunded | Relevant payment fully refunded and entitlement revoked under policy | No |
| disputed | Payment dispute/chargeback open; access suspended pending resolution | No by default |
| revoked | Explicitly revoked under an authorized policy | No |

State changes must be server-authoritative and recorded as events. A client must never set a membership to active.

### Core transitions

- Checkout begins → `pending_payment`.
- Verified successful initial payment → `active` and create a paid entitlement period.
- Verified successful renewal → extend/create the next entitlement period exactly once.
- Member cancels auto-renewal → `cancel_at_period_end`; access remains through the already-paid period.
- Current paid period ends without renewal → `expired`, unless an approved grace policy applies.
- Renewal fails → `grace_period` only if the business has explicitly enabled a grace duration; otherwise `past_due` and no access after paid-through time.
- Grace deadline passes without verified payment → `past_due` or `expired`; access denied.
- Full refund succeeds → append refund event and revoke the refunded entitlement according to the approved refund policy.
- Dispute/chargeback opens → append dispute event and suspend access by default pending review.
- Dispute is won → restore only the entitlement that remains valid under its original paid-through dates; do not invent extra time.
- Dispute is lost/chargeback confirmed → revoke affected entitlement and retain financial audit history.
- Authorized safety/admin action → `suspended` or `revoked`, with actor, reason and audit record.

## 4. Payment confirmation and renewal

### Payment authority

- A checkout redirect, client callback, uploaded receipt or screenshot is not sufficient proof of payment.
- Activate membership only after a trusted provider webhook/API verification or an explicitly approved, audited manual reconciliation workflow.
- Validate provider signature/authentication, expected merchant/account, currency, amount, transaction identity, membership/plan reference and event freshness.
- Use provider idempotency references and database uniqueness to ensure a repeated webhook cannot create duplicate periods.
- A late or out-of-order webhook must not roll membership state backwards. Reconcile against the append-only event ledger and verified provider state.
- Payment provider adapters must be isolated from membership entitlement logic so a future provider change does not rewrite the access model.
- Do not choose or implement a provider in this document. The payment method(s), provider(s), fees, settlement and refund capabilities require a separate decision.

### Renewal policy

- Auto-renewal may be offered only where the chosen provider and local legal/business requirements support it and the user has clearly consented.
- If auto-renewal is not supported, use explicit manual renewal reminders and a new verified payment; do not pretend a recurring charge occurred.
- A successful renewal extends access exactly once and must not create overlapping duplicate paid periods.
- If paid before current expiry, the next period normally begins at the current period end. If renewed after expiry, the new period begins at the verified payment time unless a clearly disclosed grace/continuity policy says otherwise.
- Store the purchased plan version and price/currency for every period. Price changes apply prospectively under a disclosed notice/consent policy; never silently charge a changed amount.

## 5. Cancellation, grace, refunds and disputes

These are proposed safe defaults; final durations, consumer terms and provider-specific behavior need owner approval.

### Member cancellation

- Provide a clear cancel-renewal action and confirmation.
- Cancellation stops future renewal; it does not automatically erase already-paid access.
- Keep access through `current_period_end` unless the member requests immediate cancellation with a refund and the approved policy grants it.
- Show the exact access end date and whether any refund is due.
- Preserve membership and payment history after cancellation.

### Grace period

- A grace period is optional and should be configurable per plan/business policy.
- Proposed default for consideration: 3 calendar days after a failed renewal, not yet approved.
- During grace, library playback remains available but new paid periods are not recorded until payment is verified.
- Once grace expires, deny new playback/download authorization.
- Do not use grace to bypass a provider's explicit fraud, chargeback or security signal; those should suspend access immediately.

### Refunds

- A refund request is not a completed refund. Wait for trusted provider confirmation.
- Full refund: revoke the corresponding entitlement according to the disclosed policy; no future access after the refund becomes authoritative.
- Partial refund: apply a documented policy (e.g. adjust period/benefit or retain access with a recorded partial refund); do not invent prorating logic silently.
- Refund events are append-only and linked to the original payment.
- Refunds and creator revenue settlement/payout are separate accounting concerns and must be designed together in the future business-systems phase.

### Disputes and chargebacks

- On a verified dispute/chargeback event, default to immediate suspension of the affected membership while reviewed.
- If the dispute is resolved in the creator/platform's favor, restore only valid remaining paid entitlement.
- If lost, revoke the affected access and record the financial loss.
- Keep an audit trail and provide an appropriate support/review path; do not expose private payment details to the creator or other members.

## 6. Playback and download authorization

Every playback session and every new HTTP Range request must pass through the Hot-noodles gateway and check:

1. Authenticated user identity.
2. Video exists, is published, not removed and belongs to the expected creator.
3. Viewer is not the creator's blocked user (or otherwise excluded under the approved safety policy).
4. Current membership entitlement is active at server time, including any approved grace period.
5. The membership has not been suspended, refunded, disputed, expired or revoked.
6. Requested operation is playback, not download.
7. If operation is download, creator's current per-video download permission is enabled.
8. Rate/concurrency controls and short-lived gateway authorization are valid.

### Membership expires during playback

- Do not issue a reusable long-lived URL that remains valid after membership expiry.
- Use short-lived gateway authorization and revalidate membership for each new request/range.
- Proposed behavior: stop authorizing new range requests once access expires; an already-open response may finish only within a bounded maximum response/lease duration (target at most 60 seconds, subject to streaming proof-of-concept). After that, terminate delivery.
- The player should show a clear membership-expired message and stop playback.
- A download already fully delivered before expiry cannot be recalled. Do not promise otherwise.
- If a creator removes a video or an account is blocked, apply the same immediate denial to new requests and terminate active delivery within the gateway's bounded revalidation window.

### Creator download controls

- Default new library videos to downloads disabled until the creator explicitly enables them.
- The UI action appears only when both entitlement and creator permission allow it.
- The server checks permission on every download request; hiding a button is not enforcement.
- A member device preference may control whether an allowed download starts automatically, but it cannot override creator permission.
- When download is disabled, playback remains possible for eligible members if the video is otherwise available.
- Once an authorized download is delivered, the platform cannot prevent copying or redistribution.

## 7. Creator controls and member experience

### Creator

- Create/edit/retire plans subject to approved business rules.
- Upload, reorder, update metadata/thumbnail and remove library videos.
- Set per-video download permission; default disabled.
- See aggregate membership and library usage information only to the extent allowed by the future privacy and business policy.
- Do not expose members' private payment credentials, unrelated account data or other creators' membership details.
- Cannot manually mark a payment as paid or grant a paid membership outside the future audited admin/grant process.

### Member

- See plan price, currency, interval, included benefits, renewal behavior and cancellation/refund terms before checkout.
- See current membership status, creator, paid-through date, renewal state and access end date.
- Start/complete checkout through an approved payment flow.
- Renew or cancel auto-renewal where supported.
- See a clear reason when library access is unavailable (payment pending, expired, suspended, video removed, creator disabled access).
- Access a transaction/history summary without exposing provider secrets.

### Public profile and library visibility

- The library section may be visible as a creator feature/teaser, but private video thumbnails and metadata must not leak to non-members unless the creator explicitly marks particular metadata public.
- Full video bytes and private thumbnails require the appropriate entitlement or owner access.
- Following does not reveal protected library content.

## 8. Security, privacy and abuse controls

- Enforce entitlement and download rules in the backend, never only in React.
- Telegram credentials, private channel identifiers, file identifiers and download URLs stay server-side.
- Use a protected gateway with Range support; never return Telegram origin URLs to clients.
- Do not log video bytes, private media identifiers, membership tokens, payment secrets or unnecessary provider payloads.
- Use least-privilege service credentials and narrow server operations.
- Rate-limit checkout creation, payment verification, membership changes, playback and downloads.
- Protect webhook endpoints with provider signature verification, replay protection and idempotency.
- Keep immutable payment and entitlement event history with role-restricted access.
- Apply account blocking, reporting and content-removal rules consistently.
- Define retention and deletion for video origin, derived thumbnails, payment records and legally required accounting records separately.
- Do not store full card numbers or security codes.

## 9. Dependencies and decisions still required

Before implementation, owner must decide or approve:

- Whether creator memberships are subscription-based, fixed-duration passes, or both.
- Supported currency/currencies and price display rules.
- Payment provider(s) and Uganda/East Africa settlement availability, fees, refund and webhook capabilities.
- Whether recurring auto-renewal is offered or only manual renewal.
- Grace-period duration (proposed 3 days, not approved).
- Refund/cancellation and dispute policy.
- Creator revenue share, platform fees, settlement timing and payout model.
- Whether complimentary/gift memberships exist and who can issue them.
- Whether creator plans have trials, promotions, member caps or tiered video access.
- The final Telegram Bot API deployment mode and protected gateway, proven for long-video Range playback.
- Membership expiry behavior for an active stream (proposed bounded 60-second maximum after expiry, subject to proof-of-concept).
- Legal terms, consumer disclosures, tax/accounting and privacy requirements for the markets served.

Do not infer these values or implement payment screens with invented prices/terms.

## 10. Implementation sequence

1. Approve product/business decisions in Section 9.
2. Select and validate payment provider(s) and membership settlement model.
3. Prove Telegram origin upload/retrieval and gateway Range streaming with representative video sizes.
4. Design normalized schema, append-only payment events, entitlement periods, webhook verification and idempotent renewal operations.
5. Threat-model payment, entitlement, creator controls, gateway and refund/dispute paths.
6. Stage database schema, RLS, server functions and gateway code in a draft PR.
7. Integrate checkout and creator/member UI only after server entitlement APIs are reviewed.
8. Run isolated payment/media proof-of-concepts only when explicitly authorized; app-wide testing remains postponed.
9. No live migration, payment activation, gateway deployment, PR merge or production release without explicit authorization.

## 11. Explicit non-goals

- Following alone never grants exclusive-member access.
- No direct Telegram links or client-visible Telegram identifiers.
- No client-side membership activation.
- No assumption that recurring billing, payments, creator payouts or membership entitlements already exist.
- No public or ordinary-feed video posts.
- No groups, group subscriptions, shared rooms or chatrooms.
- No automatic download permission.
- No wallet/credits or Admin Panel implementation in this phase.
