# Hot-noodles Creator Membership Offers — Monetization UX Specification

**Status:** Proposed product and UX contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/creator-membership-entitlement-lifecycle.md`
- `docs/creator-library-experience.md`
- `docs/creator-library-telegram-gateway.md`

This document specifies how creators present membership offers, how visitors understand and join them, and how members manage access. It does not choose prices, currency, payment providers, billing intervals, fees, creator revenue shares or legal terms. It does not implement checkout or activate payments.

## 1. Product model and boundaries

- Membership grants access to one creator's persistent private video library.
- Membership is creator-specific. Joining Creator A does not unlock Creator B.
- Following, liking, boosting, commenting or viewing View Once statuses never grants membership.
- Membership is not a group, shared room, chatroom or multi-account space.
- A membership offer is separate from public photo posts and the View Once feature.
- Creators may configure an offer only when the membership service is available and their account is eligible under approved platform rules.
- Until a verified payment and entitlement backend exists, all offer and checkout UI remains design-only; do not show a live Subscribe/Pay action that cannot complete safely.
- Creator membership administration must not depend on the future Admin Panel for routine plan editing, but platform-level grants, complimentary memberships, disputes and overrides remain reserved for the future audited admin/business-systems phase.

## 2. Creator monetization entry point

Add a **Membership** or **Exclusive access** area inside the creator's private library dashboard, separate from video upload management.

The dashboard should distinguish three states:

1. **Not configured:** explain that the creator has not published a membership offer; provide a setup entry only when the membership service is enabled.
2. **Draft offer:** creator can preview and edit privately; visitors cannot see it and cannot join.
3. **Published offer:** eligible visitors can view the approved offer summary and begin the supported checkout flow.

Also show operational state without exposing private financial details:
- Offer status (draft, published, paused, retired).
- Whether new members can join.
- Number of active members only if this aggregate is approved for creator display.
- Current library video count.
- A clear warning if an offer is published but there are no published library videos.

Do not show estimated earnings, payment balances or payout controls until a separate creator-finance and payout design is approved.

## 3. Creator offer setup journey

A creator configures an offer through a guided setup flow.

### Step 1 — Offer identity

- Offer name (for example, a creator-defined membership title).
- Short benefit description.
- Optional cover artwork, with safe crop and accessibility text.
- Clear explanation that membership unlocks this creator's private video library.
- No claim of exclusive access to unrelated creators, public posts or View Once content.

### Step 2 — Access model

The platform may eventually support one or more plans, but the first implementation should launch with the simplest approved model. The creator must not be offered unsupported billing combinations.

The setup must clearly state:
- What content is included.
- Whether all published library videos are included or access is limited by a separately approved tier model.
- Whether new videos are included automatically.
- Whether access is creator-specific.
- Whether downloads are controlled separately on each video.

Recommended initial product scope: one active membership offer per creator, granting access to all published library videos for the valid entitlement period. Multiple tiers, per-video paid unlocks, trials, coupons, bundles and lifetime access are excluded until separately designed.

This recommendation is a scope proposal, not a commercial decision or implementation.

### Step 3 — Commercial terms

Creator may enter only values supported by platform configuration:
- Price.
- Currency.
- Billing model/period.
- Renewal behavior.
- Cancellation behavior.
- Refund and dispute terms.
- Any trial or promotion, only if explicitly supported.

The UI must obtain permitted currencies, price bounds, intervals and billing modes from a server-controlled configuration. Never trust client-submitted values or silently convert currencies.

Before publishing, display a review screen showing the complete member-facing offer and creator obligations. Creator must affirm that they understand the displayed renewal, cancellation, refund and payout terms.

No default price, UGX amount, billing interval, grace period, platform fee, creator share or payout schedule is defined in this document.

### Step 4 — Preview and publish

- Show the exact visitor-facing offer preview.
- Explain that only verified payments activate membership.
- Explain that refunds, disputes and payment reversals may affect access.
- Explain creator responsibilities for lawful content, accurate descriptions and removal requests.
- Require explicit confirmation before publishing.
- Publishing must create a versioned offer snapshot; edits to price or terms must not silently alter existing members' purchased terms.
- If the creator changes price or billing terms, create a new offer version and apply it prospectively under an approved notice/consent policy.

### Step 5 — Pause, retire and edit

Creator actions:
- **Pause new joins:** existing valid members retain access until their entitlement ends; no new checkout can begin.
- **Resume:** allow new joins again if the offer is still valid.
- **Retire:** stop new joins permanently; preserve historical memberships and payment records.
- **Edit description/artwork:** may update current public presentation after validation.
- **Change price/interval:** create a new version; never rewrite past transactions or already-purchased terms.

The creator cannot manually mark a payment successful, extend paid time, issue a refund or grant complimentary paid access from the client UI.

## 4. Visitor-facing offer and conversion journey

### Profile entry

The creator's profile may show a compact **Exclusive videos** or **Private video library** entry. It must not reveal protected thumbnails, titles or video metadata to visitors who are not entitled.

If the creator has a published offer, show a clear membership entry. If the offer is paused or retired, show a neutral unavailable state rather than a broken checkout button.

### Offer detail screen

Before checkout, show all material terms in plain language:
- Creator identity and profile link.
- Offer name and benefits.
- What library content is included.
- Exact price and currency.
- Billing interval or fixed access duration.
- Whether payment renews automatically.
- Next renewal amount/date where determinable.
- How to cancel and when access ends.
- Refund/cancellation terms.
- Any trial/promotion conditions.
- Payment provider identity and supported payment method(s).
- A statement that membership is for this creator only.

No material term may be hidden behind a tooltip or only disclosed after payment.

### Checkout confirmation

1. Visitor selects Join/Continue.
2. Backend creates a pending checkout tied to the creator, offer version, member and exact amount/currency.
3. Client opens the provider's approved checkout surface.
4. On return, client displays **Payment verification pending** until server-side confirmation is authoritative.
5. Verified payment creates the entitlement and updates member access.
6. Failed, cancelled or abandoned checkout never grants access.
7. Duplicate callbacks/webhooks do not create duplicate membership periods or charges.

Do not accept screenshots, typed transaction references or client success flags as proof unless a separately approved provider-specific reconciliation flow verifies them.

### Post-checkout result

- **Verified:** show membership active, paid-through/renewal details and Open private videos.
- **Pending:** show that confirmation is still processing, with refresh/status recovery; no library access yet.
- **Failed/cancelled:** explain that no membership was activated and provide a safe retry path.
- **Unknown provider outcome:** reconcile server-side before allowing another payment attempt, to avoid accidental duplicate payment.

## 5. Member membership-management centre

Provide a **Memberships** section in the signed-in user's account/settings area. It lists memberships across individual creators, not a shared subscription group.

Each membership card shows:
- Creator avatar/name.
- Offer/plan name.
- State: active, cancellation scheduled, grace/past due, expired, suspended, disputed or refunded.
- Paid-through/access end date.
- Renewal status and next renewal amount/date where known.
- Manage and Open library actions.

A detail screen includes:
- Current purchased offer version.
- Payment/transaction history summary.
- Renewal and cancellation state.
- Access start/end dates.
- Payment support reference that is safe to share with support.
- Clear status explanation and recovery action.

Do not expose full provider payloads, credentials, card data or another user's financial information.

### Cancellation

- For auto-renewing plans, show **Cancel renewal** (not a misleading immediate-delete action).
- Explain the next charge that will be prevented and the exact access end date.
- Require confirmation.
- On success, show cancellation scheduled and preserve access through the already-paid period, subject to the approved terms.
- If the plan is fixed-duration/non-renewing, do not show a cancel-renewal control.
- Immediate cancellation/refund must be a separate explicit flow only if the approved provider and policy support it.
- A cancellation request that fails must not be presented as successful.

### Renewal and payment failure

- Show a clear renewal due/failed state and a verified payment recovery action where supported.
- A grace period is shown only if the business has approved and configured one.
- Do not promise access during grace unless the server confirms the entitlement is valid.
- If payment remains unresolved, show the access end date and the library's locked state.
- A successful renewal updates status only after provider verification.

### Expiry and access loss

When membership expires:
- Keep the membership in history with an expired label.
- Remove protected library access immediately according to server entitlement state.
- Preserve the creator's public profile and public photo content.
- Show a clear path to rejoin only if the creator has a currently published offer.
- Do not delete the member's own account data or unrelated saved content.

### Refunds and disputes

- Show refund requested/pending only when a valid request exists.
- Show completed refund only after provider confirmation.
- If a dispute suspends access, explain that access is temporarily unavailable and provide a support route.
- Do not expose sensitive dispute evidence or payment-provider internals.
- Preserve a clear event history for the member.

## 6. Creator membership management and reporting

Creator-facing member management should be privacy-minimal.

Potential creator view, subject to privacy/business approval:
- Aggregate active member count.
- Aggregate new memberships and cancellations over a period.
- Membership status counts.
- Offer status and version.
- Library usage aggregates.

Do not initially expose:
- Member payment credentials.
- Full transaction/provider references.
- Personal payment details.
- Private viewer activity or detailed watch history.
- Member lists unless there is a clear product need and an approved privacy policy.
- Earnings balances, payout estimates or financial statements before the separate creator accounting design.

Creators may need a limited member support view, but it must disclose only necessary identity and entitlement status. Do not add public member lists, member-to-member messaging, groups or chatrooms.

## 7. Creator revenue, fees and payouts — separate business system

Membership payments create financial obligations that cannot be represented by a simple membership status field.

Before any live monetization, separately define:
- Gross payment amount and currency.
- Provider processing fees.
- Platform fee/commission.
- Creator net share.
- Refund and chargeback allocation.
- Settlement currency and FX conversion policy, if applicable.
- Minimum payout threshold, if any.
- Payout frequency and settlement delays.
- Creator identity/KYC and tax obligations where applicable.
- Payout destination and verification.
- Negative balances, reserves and fraud loss handling.
- Financial ledger, reconciliation and statements.
- Creator dispute/support process.

No wallet, withdraw button, payout account, commission percentage, earnings promise or platform fee is included in this phase. These belong to the future Admin Panel and business-systems phase with proper accounting and audit controls.

## 8. Pricing, currency and payment-provider decisions

The interface is designed to support server-approved currencies and payment methods, but this document intentionally selects none.

Before implementation, approve:
1. Initial target markets and eligible creator/member countries.
2. Supported settlement and display currencies.
3. Whether Uganda Shillings (UGX) is the launch currency, and whether cross-border currencies are needed.
4. Payment provider(s), merchant onboarding requirements, fees, settlement timing and refund/chargeback support.
5. One-time fixed-duration passes versus recurring subscriptions, or a phased choice.
6. Whether auto-renewal is supported and how explicit consent is collected.
7. Price bounds and any platform-wide restrictions.
8. Creator revenue share and platform commission.
9. Refund, cancellation, tax and consumer disclosure terms.
10. Whether creators may publish a free library without a paid offer.

Provider availability, local regulatory obligations and current fees must be researched and approved before selecting a provider. Do not infer a provider from the user's location or implement one by assumption.

## 9. Security and integrity requirements

- Offer and plan versions are server-owned and immutable once referenced by a completed payment.
- Checkout amount/currency/creator/plan version are fixed server-side before provider handoff.
- Entitlement activation requires verified provider evidence and idempotent processing.
- Payment events are append-only; never overwrite history to hide failed/refunded/disputed events.
- Cancellation and plan edits use authenticated, authorized server operations.
- Creator cannot alter membership state or payment status.
- Member cannot grant themselves access by changing local storage, query parameters or API payloads.
- Every protected playback and download request rechecks current entitlement.
- Payment webhook signatures, replay protection, amount/currency checks and provider transaction uniqueness are mandatory.
- Avoid leaking member identity, payment state or private library metadata to other visitors.
- All admin grants, reversals and overrides require future role-based authorization and immutable audit records.

## 10. Required UX states

Design and implement explicit states for:
- Creator has not configured an offer.
- Offer draft, published, paused and retired.
- Creator offer setup incomplete or invalid.
- Offer changed while visitor is viewing it.
- Creator has no published videos.
- Checkout starting, pending, verified, failed, cancelled and unknown.
- Duplicate payment notification or delayed webhook.
- Membership active, cancellation scheduled, grace, past due, expired, suspended, refunded, disputed and revoked.
- Renewal succeeds, fails or remains unconfirmed.
- Cancellation succeeds or fails.
- Refund requested, pending, succeeded or failed.
- Creator pauses/retires offer while members remain active.
- Creator removes all videos or deletes account.
- Network/provider outage and reconciliation delay.

All uncertain payment states fail closed for protected content. Never tell a user they have paid or have access until the backend confirms it.

## 11. Recommended staged delivery

### Stage A — Offer and membership UX prototype
- Static/non-transactional screens only.
- Creator offer editor and preview.
- Visitor offer detail.
- Membership centre and status screens using clearly labelled sample data.
- No payment buttons connected to a live provider.
- No entitlement grants or database mutation.

### Stage B — Provider and business decision
- Research provider capabilities for target countries/currencies.
- Compare merchant onboarding, recurring support, fees, settlement, refunds, disputes and webhooks.
- Approve commercial terms and creator revenue accounting.
- No production payment activation before approval.

### Stage C — Backend and checkout implementation
- Versioned offer and plan model.
- Append-only payment event ledger.
- Verified webhook/API integration.
- Idempotent membership and entitlement period operations.
- RLS and server-side authorization.
- Checkout, renewal, cancellation, refund and dispute handling.
- Draft PR and isolated sandbox proof-of-concept.

### Stage D — Controlled launch
- Explicit authorization for live migrations, provider credentials, gateway deployment and release.
- Reconciliation and rollback plan.
- App-wide testing remains postponed until the owner explicitly reopens it.

## 12. Acceptance criteria before live monetization

- Visitor sees complete price, currency, interval, renewal and cancellation terms before checkout.
- A creator can preview an offer and understand exactly what members receive.
- Offer edits do not rewrite prior purchased terms.
- Pending, failed or ambiguous payments never grant access.
- Verified payments activate the correct creator-specific entitlement exactly once.
- Cancellation prevents future renewal but preserves paid access as specified.
- Refunds/disputes update entitlement only after trusted confirmation and policy evaluation.
- Members can inspect status, access end date and payment history.
- Creators cannot self-verify payments, issue unapproved grants or alter financial history.
- Creator revenue and payout are backed by a separate auditable ledger before any earnings promise.
- Playback/download gateway checks current entitlement on every protected request.
- No invented provider, price, currency, interval, fee or payout promise is shipped.

## 13. Explicit non-goals

- No payment provider selection or integration in this design.
- No real checkout, recurring charge, wallet, payout or commission implementation.
- No Admin Panel, administrator grant controls or manual payment verification UI.
- No client-side entitlement activation.
- No membership access based on following.
- No groups, group memberships, shared rooms or chatrooms.
- No changes to View Once or ordinary photo-feed rules.
- No database migration, deployment, production payment activation, PR merge or testing in this documentation phase.
