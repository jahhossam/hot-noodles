# Hot-noodles — Creator Monetization, Earnings and Payout Experience

**Status:** Proposed product/business and UX contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library and membership  
**Related documents:**
- `docs/creator-membership-entitlement-lifecycle.md`
- `docs/creator-membership-offer-ux.md`
- `docs/member-creator-membership-journey.md`
- `docs/creator-library-audience-access-rules.md`

This document defines the creator-facing financial dashboard and the accounting boundaries needed to support paid memberships. It does not select a payment provider, fee schedule, payout rail, launch currency, tax treatment or commercial policy. It does not create a wallet, move money, activate payments, or implement an Admin Panel.

## 1. Financial model principles

1. **Separate customer payments, platform revenue and creator earnings.** They are related but are not interchangeable balances.
2. **A payment is not earnings until it is verified and allocated.** Client redirects, screenshots and self-reported references are not evidence.
3. **Use an append-only financial ledger.** Corrections are new reversing/adjusting entries; never silently overwrite historical financial events.
4. **Use integer minor units.** Store amounts in the currency's minor unit (or the currency's defined exponent); never use floating-point arithmetic for money.
5. **Every amount has a currency.** Do not add or compare amounts across currencies without a separately defined FX conversion event and rate provenance.
6. **Show gross, deductions and net separately.** Never label gross sales as creator take-home earnings.
7. **Payouts are a separate settlement lifecycle.** A displayed earnings balance is not a promise that money has already been sent.
8. **Entitlement and financial accounting are separate domains.** A membership may be active while a payout is pending; a payout delay must not silently revoke a valid paid membership.
9. **Refunds, chargebacks, reversals and disputes must reconcile idempotently.**
10. **Creator financial information is private.** Creators see only their own creator-account financial data.

## 2. Proposed money flow

The intended accounting flow is provider-neutral:

`customer payment → provider verification → payment allocation → creator/platform allocation → available or reserved balance → payout request/settlement`

A simplified transaction breakdown should be presented as:

| Component | Meaning |
|---|---|
| Customer gross payment | Amount charged/received from the member |
| Tax collected/remitted | Tax component, if applicable and determined by approved tax policy |
| Provider fee | Payment processor charge, if charged to the platform |
| Refund/reversal reserve | Amount held or reversed under the approved risk policy |
| Platform fee | Platform's approved commission |
| Creator net allocation | Amount allocated to the creator under the applicable offer terms |
| Payout adjustments | Explicit documented adjustments, not hidden deductions |
| Creator available amount | Net amount eligible for payout after holds and settlement rules |

This is a conceptual breakdown, not a formula or fee commitment. The order and treatment of taxes, provider fees, refunds and platform commission depend on the approved legal, provider and commercial model. Do not hard-code a percentage or assume who absorbs a fee.

## 3. Creator earnings dashboard

Create a dedicated private **Earnings** destination in the creator's account/library management area.

### Overview cards

Show separate values for:
- **Gross membership sales** in the selected period.
- **Refunds and reversals** in the selected period.
- **Provider fees** where the creator is contractually responsible for them or where they are included in the reporting model.
- **Platform fees** deducted under the creator's accepted terms.
- **Net creator earnings** allocated for the selected period.
- **Available for payout** after settlement/hold rules.
- **Pending** amounts awaiting provider settlement, reconciliation or a risk hold.
- **Already paid out** during the selected period.

Every card must:
- Display its currency.
- State the date range and whether it is gross, net, pending, available or paid.
- Offer a clear definition/help explanation.
- Avoid combining different currencies.
- Distinguish period activity from current balance.

Do not show a single ambiguous “Balance” figure that mixes pending, available and already-paid amounts.

### Time filters

Proposed filters:
- Last 7 days.
- Last 30 days.
- Current month.
- Previous month.
- Custom date range.

Date ranges must use a clearly stated timezone and inclusive/exclusive boundary convention. The dashboard should explain that provider settlement timing can make payment date and membership activation date differ.

### Creator performance breakdown

Subject to privacy and approved reporting thresholds, show:
- Paid memberships activated in the period.
- Successful renewals.
- Failed/pending payments.
- Active paid memberships count.
- Membership cancellations and expiries.
- Gross sales and net creator allocation by offer.
- Refunds/disputes by status.

Do not expose individual members' payment credentials, full provider payloads, unrelated memberships or detailed video-view history. Member-level identity should not be included in financial reports unless there is a clear operational/legal need and an approved privacy policy.

## 4. Transaction and ledger history

Provide a searchable, paginated transaction history with:
- Date/time.
- Transaction/reference ID safe for display.
- Event type.
- Related creator offer.
- Currency.
- Gross amount.
- Fees/tax/refund adjustments as separate fields where applicable.
- Creator net allocation.
- Current settlement status.
- Related payout reference if settled.

Suggested event types:
- Membership payment verified.
- Renewal payment verified.
- Creator allocation posted.
- Provider fee recorded.
- Platform fee recorded.
- Refund requested.
- Refund completed.
- Chargeback/dispute opened.
- Chargeback/dispute resolved.
- Reversal/adjustment posted.
- Payout reserved.
- Payout submitted.
- Payout paid.
- Payout failed.
- Payout returned.
- Manual correction with audited reason.

A transaction detail view should show a transparent breakdown and event timeline. It must never expose secret provider tokens, full card/mobile-money credentials, webhook signatures or internal fraud signals.

### Ledger invariants

- Each provider event has a stable provider event ID and idempotency key.
- Duplicate webhook delivery cannot duplicate payment allocation, fee allocation, refund or payout.
- Each financial posting is immutable and references the originating event.
- Corrections are explicit compensating entries with actor, reason, timestamp and source reference.
- Amounts are stored as integer minor units and currency codes.
- Creator allocations reconcile to source payment and the applicable offer/commission version.
- The ledger can be recomputed/reconciled from verified source events.
- Financial totals are server-derived; never trust client-calculated balances.

## 5. Available, pending and reserved earnings

Use explicit balance categories rather than one mutable wallet number:

- **Pending:** payment received or verified but not yet eligible for payout because provider settlement/reconciliation is incomplete.
- **Available:** creator allocation that has cleared the approved settlement and risk rules and can be requested for payout.
- **Reserved/on hold:** funds temporarily unavailable because of a disclosed reserve, refund window, dispute or compliance review.
- **Paid:** amount confirmed as successfully settled to the creator.
- **Reversed/adjusted:** amount removed or corrected through an auditable ledger event.

These are reporting/accounting categories, not a spendable token wallet. Do not allow creators to transfer balances to each other, spend earnings in the app or treat pending amounts as cash.

The reserve period, minimum payout threshold, negative-balance treatment and risk hold rules require explicit approval. Do not invent durations or thresholds.

## 6. Payout experience

A creator should see a **Payouts** section only after the platform has selected and integrated a lawful, supported payout provider and approved the payout policy.

Before requesting a payout, disclose:
- Supported payout destination types and countries.
- Required identity/business verification.
- Minimum payout threshold and any maximums.
- Payout fees and who bears them.
- Expected processing window and what it means.
- Currency and any FX conversion.
- Tax/reporting requirements.
- Reasons a payout can be held, rejected or reversed.
- How to update payout details securely.

### Payout lifecycle

Proposed states:
- `not_configured`
- `verification_required`
- `eligible`
- `requested`
- `reserved`
- `processing`
- `paid`
- `failed`
- `returned`
- `cancelled`
- `held_for_review`

The backend must atomically reserve the available amount when a payout request is accepted. Concurrent requests must not reserve the same funds twice. Failed or returned payouts must release or reclassify the reservation through an auditable event. A payout is marked paid only after authoritative provider confirmation, not after submitting a request.

Do not build payout controls before provider, KYC/verification, tax and legal requirements are settled.

## 7. Refunds, chargebacks and negative adjustments

- A refund request and a completed refund are distinct states.
- Refunds must reference the original payment and preserve the original ledger entries.
- Full and partial refund allocation between creator and platform must follow an approved written policy.
- Chargebacks/disputes must be tracked separately from refunds.
- A disputed amount may be reserved/held according to disclosed rules and applicable law.
- If funds were already paid out, define whether and how a creator balance can become negative; do not silently deduct unrelated future earnings.
- Any creator-facing adjustment must identify the event category, amount, currency, date and a safe reference.
- Entitlement changes are handled by the membership entitlement system, not by the creator earnings dashboard alone.

The platform must define who bears provider fees on refunds, chargebacks and failed payments before implementation.

## 8. Offer terms and historical earnings

Every membership payment must be associated with the exact offer version and commercial terms accepted by the member.

If a creator changes price or platform commission:
- New terms apply only to new purchases or renewals where the member has been properly informed and has accepted the applicable terms.
- Historical transactions retain their original fee and allocation basis.
- Do not recalculate past earnings using today's commission setting.
- Any change to recurring billing must follow provider capabilities, consent and applicable law.

The creator dashboard should show the offer version or effective terms relevant to each transaction, without exposing internal configuration secrets.

## 9. Exports and statements

Proposed creator tools:
- Download a transaction CSV for a selected date range.
- Download payout history.
- View monthly earnings statements.
- View adjustment/refund detail.

Exports must:
- Include currency on every monetary row.
- Include clear date/time and timezone.
- Separate gross, fee, tax, refund, net allocation and payout.
- Avoid member sensitive data and payment credentials.
- Be generated only for the authenticated creator.
- Use short-lived private download access and avoid public permanent URLs.
- Record export access in the security/audit trail where required.

Tax invoices/receipts and statutory statements require jurisdiction-specific review and must not be represented as compliant until approved.

## 10. Creator and platform privacy boundaries

Creator can see:
- Their own sales and allocation summaries.
- Their own membership offer performance.
- Their own payout status and history.
- Limited member entitlement status necessary to provide library access.
- Transaction references and safe reconciliation context for their own creator account.

Creator cannot see:
- Other creators' earnings.
- Platform-wide revenue or fee configuration.
- Other creators' member lists or payment events.
- Member card/mobile-money credentials.
- Provider secret payloads, webhook signatures or internal fraud scoring.
- Unrelated member activity or detailed viewing histories.

Platform staff access to financial records must be role-limited and audited. Admin roles, approval workflows and detailed administrative controls belong to the future Admin Panel/business-systems phase.

## 11. Reporting definitions

The dashboard must publish a glossary to prevent misleading financial labels:

- **Gross sales:** verified customer payment amount before the defined deductions.
- **Refunds:** amounts returned to customers and recorded against original transactions.
- **Provider fees:** fees charged by payment providers.
- **Platform fees:** platform commission under the applicable accepted terms.
- **Creator net allocation:** amount allocated to creator after the deductions specified by policy.
- **Pending earnings:** creator allocation not yet eligible for payout.
- **Available for payout:** cleared creator allocation eligible under current payout rules.
- **Paid out:** amount confirmed as successfully sent to creator.
- **Active members:** members with a currently valid entitlement, not a count of all historical purchases.

Definitions must be consistent across dashboard cards, transaction detail, exports and any future admin reporting.

## 12. Initial release recommendation

Do not build a complete financial dashboard before the payment and payout model is approved. The first operational release should be narrow:
- Provider-verified membership payment events.
- Correct per-creator entitlement activation.
- Immutable payment/allocation ledger.
- Creator-only gross/net reporting with clearly defined fee treatment.
- Transaction history with pending/verified/refunded/disputed states.
- Payout display only after a real provider and payout policy exist.

If payouts are not yet supported, say so plainly. Do not display a fake available balance or a nonfunctional Withdraw button. If the initial release has no creator payout, disclose that commercial arrangement before a member purchases.

## 13. Acceptance criteria

- Gross payments, platform fees, provider fees, refunds, creator allocations and payouts are distinct values.
- Each displayed amount has a currency and date range.
- Different currencies are never summed without an explicit FX event.
- Financial amounts use integer minor units, not floating point.
- Duplicate provider events cannot duplicate ledger postings.
- Ledger history is append-only and corrections are auditable.
- Creator earnings are calculated server-side from verified events and accepted offer terms.
- Pending, reserved, available and paid amounts are not conflated.
- Payout requests reserve funds atomically and cannot double-spend an available amount.
- Payout status becomes paid only after provider confirmation.
- Refunds, chargebacks and returned payouts reconcile through explicit ledger entries.
- Historical earnings retain their original commercial terms.
- Creators can access only their own financial data.
- Exports contain no credentials or unrelated member data.
- No unapproved fees, thresholds, reserves, payout promises or tax claims are shown.
- No payment provider, payout integration, wallet, admin console or live financial change is activated by this specification.

## 14. Decisions requiring owner, legal and business approval

1. Whether creators receive revenue share, fixed compensation or another model.
2. Launch countries and currencies, including whether UGX is first.
3. Payment provider(s), settlement currencies and provider fee treatment.
4. Platform commission and whether provider fees are deducted before or after commission.
5. Tax collection, withholding, invoicing and reporting responsibilities by jurisdiction.
6. Whether payouts exist at initial launch and which payout provider/rails are supported.
7. Creator identity/KYC and business verification requirements.
8. Minimum payout threshold, maximums, reserve/hold duration and payout schedule.
9. Refund, partial refund, chargeback and negative-balance allocation policy.
10. FX conversion policy, rate source, timing and spread disclosure.
11. Whether the platform pays creators directly or uses a marketplace/split-payment provider.
12. Financial record retention, statements and export requirements.
13. Creator-facing visibility of member-level transaction references.
14. How commercial term changes apply to existing recurring memberships.

No decision above should be inferred from this proposal. No provider integration, payout request, money movement, database migration, code, tests, deployment, production change, or PR merge is authorized.
