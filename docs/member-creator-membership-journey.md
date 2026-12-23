# Hot-noodles — Member Creator Membership Journey

**Status:** Proposed product and UX contract; documentation only  
**Parent roadmap:** Phase 7 — Creator library and membership experience  
**Related documents:**
- `docs/creator-membership-offer-ux.md`
- `docs/creator-membership-entitlement-lifecycle.md`
- `docs/creator-library-audience-access-rules.md`
- `docs/creator-library-experience.md`
- `docs/creator-library-playback-and-download-experience.md`

This document defines the member-facing journey for discovering a creator offer, joining, paying, accessing creator libraries and managing memberships. It does not select a payment provider, activate payments, set prices or currencies, implement billing, or modify production data.

## 1. Product principles

1. A membership belongs to one creator. Membership in Creator A's library never grants access to Creator B.
2. Following a creator is free and does not grant paid library access.
3. A visitor must see the full offer terms before initiating payment.
4. Only verified payment-provider evidence or an approved audited reconciliation can activate entitlement.
5. A pending payment is not an active membership.
6. Members must be able to understand their access status, paid-through date and cancellation consequences.
7. Membership access and creator library publication are separate: an active member cannot access removed or restricted content.
8. The member's membership centre is private to that member.
9. The creator does not receive the member's private payment history, unrelated memberships or detailed viewing history.
10. No groups, shared rooms, chatrooms or public member-to-member spaces are introduced.

## 2. Discovery journey

A visitor may discover an exclusive library through:
- A creator's public profile library entry.
- A public creator photo post that links to the creator profile or offer.
- A shared public creator profile/offer link.
- A future curated discovery surface, if separately approved.

Discovery must not expose protected video titles, descriptions, private thumbnails, internal media identifiers or member lists.

The visitor sees:
- Creator's public profile identity.
- A clear indication that an exclusive library exists.
- Published offer title and description.
- What access includes, using creator-approved terms.
- Price, currency and billing interval only when configured and confirmed.
- Whether billing is recurring or fixed-duration, with explicit wording.
- Renewal, cancellation, expiry and refund terms before checkout.
- Any geographic, age or eligibility restrictions that apply.

Do not show fabricated prices, unsupported payment methods, unapproved claims or a checkout button when the offer is paused/retired.

## 3. Offer detail and decision screen

Before payment, the visitor should be able to review:
- Creator identity and the exact creator account receiving the membership.
- Offer name and description.
- Included library access and any exclusions.
- Price and currency.
- Billing type: recurring or fixed-duration.
- Billing interval or access duration.
- Whether automatic renewal occurs.
- How and when cancellation takes effect.
- Paid-through date behavior.
- Refund and dispute policy.
- Supported payment method/provider and any additional charges, if applicable.
- Any limitations on download access.
- Link to applicable membership terms and privacy information.

Require an explicit user action to proceed. Do not preselect optional recurring billing consent or hide renewal terms in small print.

If the creator changes an offer, the member must be shown the currently selected published offer version. Existing memberships retain their previously agreed terms unless the member explicitly accepts a new offer or applicable law requires otherwise.

## 4. Join and checkout journey

Recommended states:

`offer_viewed → checkout_started → payment_pending → payment_verification → active`

Alternative outcomes:
- `payment_failed`
- `payment_cancelled`
- `payment_expired`
- `payment_unknown`
- `verification_required`

UX behavior:
1. Member selects Join.
2. App confirms creator, offer, price, currency, billing type and terms.
3. Backend creates an idempotent checkout/payment attempt.
4. Member completes payment through the approved provider.
5. UI shows pending while server verifies provider evidence.
6. Entitlement becomes active only after verified payment.
7. Member receives an in-app confirmation and can enter the creator library.

The client must never activate membership based on a success redirect, screenshot, user-entered reference alone or local state. Unknown payment state must remain pending/reconciling until resolved; do not ask the user to pay again without checking whether the first attempt succeeded.

A repeated tap or network retry must not create duplicate charges or duplicate entitlement periods.

## 5. Post-payment confirmation

After verified activation, show:
- Creator name and profile link.
- Membership status: Active.
- Offer/plan name and version.
- Amount and currency paid.
- Start date.
- Paid-through/access end date where applicable.
- Renewal status and next billing date if recurring.
- Payment receipt/reference from the provider where appropriate.
- Button to open the creator's library.
- Link to manage this membership.

Do not show a generic “payment successful” state before server verification. If provider confirmation is delayed, explain that verification is still pending and provide a safe way to check status.

## 6. Member Memberships centre

Provide one private **My Memberships** destination accessible from the member's account/navigation.

The overview should show each creator membership as a separate row/card with:
- Creator identity and profile link.
- Offer/plan name.
- Current status.
- Paid-through/access end date.
- Renewal state and next renewal date if recurring.
- A clear action appropriate to the state: Open library, Manage, Resume payment, Rejoin or Contact support.

Default ordering:
1. Active memberships.
2. Cancellation scheduled but access still active.
3. Payment pending/verification.
4. Past-due or grace-period memberships.
5. Expired, refunded, disputed, suspended or revoked memberships.

Allow opening a membership detail view without exposing it publicly on the member profile.

## 7. Membership detail view

For a selected creator membership, show:
- Creator identity.
- Offer name and accepted version.
- Current membership state.
- Start date and paid-through date.
- Renewal status.
- Next payment date/amount if recurring and known.
- Payment history for this creator membership only.
- Cancellation controls and effective date.
- Relevant refund/dispute/support route.
- Library access status.
- Clear explanation if access is blocked because the creator removed content, paused an offer, or the account is restricted.

Do not conflate a membership's financial state with the availability of every video. An active membership can exist while a specific video is unavailable due to creator removal or moderation.

## 8. Renewal and payment failure

### Recurring membership
If recurring billing is selected and approved:
- Show next renewal date and amount.
- Notify the member before renewal only where required by law/provider policy or approved product policy.
- Use provider-confirmed recurring payment events to renew entitlement.
- Never extend access based only on a client timer.
- Use idempotency to avoid duplicate renewal periods.
- If payment fails, display the actual status and next action.
- Apply only an explicitly approved retry/grace policy.
- Do not invent a grace period; the previously discussed three-day period remains unapproved.

### Fixed-duration membership
- Show the paid-through date and that access ends then unless the member purchases another period.
- Do not imply automatic renewal.
- A later purchase creates a new entitlement period according to the approved stacking/extension policy.
- The app must define whether a purchase made before expiry extends from the existing paid-through date or begins immediately; this remains an owner decision.

### Payment pending or unknown
- Preserve the payment attempt reference.
- Provide a Refresh status action that queries the server.
- Avoid encouraging duplicate payment while the first attempt is unresolved.
- If the provider confirms failure, clearly offer a retry path.
- If reconciliation is needed, explain that the payment is being checked without exposing internal operations.

## 9. Cancellation and expiry

Cancellation UX must distinguish:
- Cancel automatic renewal.
- End access immediately.
- Request refund.
- Report a payment problem.

These are not interchangeable actions.

For recurring billing:
- Explain whether cancellation stops the next renewal but preserves access until paid-through expiry.
- Require confirmation before changing renewal state.
- Show the effective cancellation date.
- Confirm the result only after the server/provider accepts it.
- If cancellation is pending provider confirmation, show that state.

For fixed-duration access:
- Explain that there may be no automatic renewal to cancel.
- Offer renewal/rejoin only when permitted.

At expiry:
- Server entitlement becomes inactive based on authoritative timestamps/provider events.
- Subsequent library metadata, thumbnail, playback and download requests are denied.
- The member's history remains visible according to retention policy.
- The UI offers rejoin if the creator's offer is still available.

## 10. Refunds, disputes and reversals

- A member can find the applicable refund policy and the supported request route.
- Do not promise refunds that the provider or platform terms do not permit.
- A refund request is not itself a completed refund.
- A verified full refund may revoke or adjust entitlement according to the disclosed policy.
- Partial refunds require an explicit entitlement/period policy.
- Chargebacks and payment disputes follow the provider's verified event and platform dispute workflow.
- A disputed payment may suspend access only according to disclosed policy and applicable law.
- If a payment is reversed after access was granted, reconcile entitlement and payment ledger idempotently.
- Keep payment event history auditable; do not overwrite prior payment evidence.

## 11. Multiple creator memberships

A member can hold memberships to multiple creators independently.

The UI must:
- Show each membership separately.
- Keep status, dates, price and payment history scoped to the correct creator.
- Allow managing or cancelling one membership without affecting others.
- Avoid presenting a combined membership as a single subscription unless a future product explicitly defines such a bundle.
- Make creator identity unambiguous during checkout and cancellation.
- Never share one creator's entitlement with another creator's library.

## 12. Access failures and support

Provide clear states for:
- Not a member.
- Payment pending.
- Payment verification delayed.
- Payment failed.
- Active membership but item removed.
- Membership expired.
- Renewal failed/past due.
- Cancellation scheduled.
- Refund/dispute pending.
- Membership suspended/revoked.
- Creator offer paused/retired.
- Creator account unavailable.
- Library gateway temporarily unavailable.

Support actions should carry a safe case/reference ID and relevant membership context. Do not include payment credentials, private media URLs, Telegram IDs or full sensitive provider payloads in user-facing support forms.

## 13. Notifications and receipts

Notifications are a separate product system and may be implemented later. This document defines the events that should be available for that future work:
- Payment verification completed.
- Membership activated.
- Upcoming renewal where applicable.
- Renewal succeeded or failed.
- Cancellation confirmed.
- Membership nearing expiry where approved.
- Membership expired.
- Refund/dispute status changed.
- Access restored or revoked.

Do not block the membership core on the currently deferred in-app notification system. Essential payment receipts and legally required communications must use the approved provider/platform channel and be designed separately.

## 14. Privacy and account controls

- Membership lists are private to the member by default.
- Do not publish memberships on profiles or in feeds.
- Creators may receive only the minimum operational entitlement data needed to provide service, such as current active entitlement and access end date where necessary.
- Creators do not receive unrelated memberships, payment methods, full transaction history or detailed watch history.
- Payment details remain with the payment provider unless the platform has a clear lawful need to retain a limited reference.
- Account deletion, data export and retention follow the platform's approved privacy and deletion policies.
- Do not use membership status to reveal sensitive personal traits or infer private interests to other users.

## 15. Initial release recommendation

For the first member-facing release:
- One membership per creator at a time.
- A simple creator offer page with full terms.
- Provider-verified checkout only.
- A private My Memberships centre.
- Clear active/pending/expired/cancelled states.
- Manual/fixed-duration or recurring billing only after the relevant provider and business model are approved.
- No unapproved grace period, discount system, bundles or cross-creator subscription.
- No member-visible public membership list.
- No dependency on the deferred in-app notifications system for core entitlement correctness.

## 16. Acceptance criteria

- Visitor can inspect full published offer terms before checkout.
- Creator identity, amount, currency and billing terms are explicit at confirmation.
- Client redirect or self-reported payment never activates entitlement.
- Pending and unknown payment states do not grant access or prompt unsafe duplicate payment.
- Successful verified payment activates only the correct creator membership.
- Member can see and manage multiple creator memberships independently.
- Cancellation clearly states whether access continues to paid-through expiry.
- Fixed-duration access does not imply recurring billing.
- Renewal and expiry rely on server/provider evidence, not client timers.
- Refunds and disputes reconcile with entitlement idempotently.
- Membership list and payment history remain private.
- Creator sees no unrelated member financial or viewing data.
- A membership does not grant access to removed/restricted items.
- No groups, shared rooms or chatrooms are introduced.

## 17. Decisions requiring owner and business approval

1. Launch payment provider(s) and supported payment methods.
2. Launch countries and currencies, including whether UGX is the first currency.
3. Fixed-duration versus recurring billing for the initial offer.
4. Whether members can hold one active offer per creator only or multiple tiers later.
5. Pricing, renewal intervals, taxes, fees and creator revenue share.
6. Cancellation timing and provider integration behavior.
7. Refund, partial refund and chargeback policies.
8. Whether early renewal stacks onto the existing paid-through date.
9. Whether any grace period exists (no duration approved).
10. Required receipts, renewal notices and legally mandated communications.
11. Membership and payment history retention.
12. What minimum member information a creator can see.

Do not silently convert these proposals into implementation decisions. No provider integration, payment activation, database migration, code, tests, deployment, production changes or PR merge is authorized by this document.
