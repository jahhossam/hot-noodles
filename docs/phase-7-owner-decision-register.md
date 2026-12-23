# Hot-noodles Phase 7 — Owner Decision Register

**Status:** Open decision register; recommendations are not approvals  
**Scope:** Private creator video library, paid creator memberships and protected media delivery  
**Parent audit:** `phase-7-creator-library-architecture-dependency-audit.md`  
**Last updated:** 2026-12-23

This register converts unresolved product, commercial and operational choices into explicit decisions. It is designed to prevent the implementation from silently inventing prices, payment rules, media limits or security behavior.

**Decision rule:** A recommendation below is a proposed starting point only. It does not become a product commitment, database default, provider integration or production behavior until the owner explicitly approves it. Decisions may be approved individually; unresolved decisions remain blockers only for the components that depend on them.

## 1. Decision status summary

| Area | Current status | Blocks |
|---|---|---|
| Launch market | Approved: Uganda-only initial pilot | Launch-market assumptions and payment-provider research |
| Currency | Approved: UGX for initial Uganda launch | Future offer/pricing schema and checkout (implementation deferred) |
| Membership billing model | Open | Plans, renewal and entitlement transitions |
| Offer structure | Recommendation available | Creator offer UI and schema |
| Payment provider | Open; compare candidates | Checkout and webhook integration |
| Price, platform fee and creator share | Open | Checkout disclosure and financial ledger |
| Cancellation, refunds and disputes | Open | Membership state machine and support |
| Grace period | Open | Renewal-failure entitlement policy |
| Telegram deployment mode and delivery path | Open; PoC required | Origin adapter and protected gateway |
| Hosting and operating budget | Open | API, gateway, workers and queue |
| Video constraints and quotas | Open; profile first | Upload API, worker and quota schema |
| Download policy | Recommendation available | Download authorization |
| Publication review | Recommendation available | Creator publishing workflow |
| Playback progress and privacy | Open | Player/session data model |
| Moderation and rights operations | Open; operational owner needed | Reports, takedowns and appeals |
| Creator earnings/payouts | Deferred pending commercial/legal choices | Ledger and payout features |

## 2. Commercial and membership decisions

### D01 — Launch market

- **Question:** Which country or countries can creators and members use at launch?
- **Approved value:** Uganda only for the initial launch/pilot. Keep the architecture extensible so additional countries can be added deliberately later; this approval does not authorize an East African or international launch.
- **Options considered:** Uganda only; Uganda plus named East African markets; broader international launch.
- **Consequences:** Initial payment-rail research, currency and pricing work, tax/legal review, creator eligibility and support should be scoped to Uganda. Expansion requires a separate product/operational review.
- **Status:** APPROVED by the product owner on 2026-12-23.

### D02 — Currency

- **Question:** Which currency is intended for offers, charges, refunds and creator earnings when financial features are eventually activated?
- **Approved value:** UGX for the initial Uganda-only launch. Keep explicit ISO currency fields and an extensible model for possible future markets; this does not approve multi-currency launch.
- **Implementation boundary:** This is a future product rule only. Do not implement checkout, payment collection, creator earnings, payouts, wallets or credits now. Financial systems and money movement are deferred until the final business-systems phase, after core product and infrastructure work.
- **Consequences:** When that later phase is authorized, pricing, provider capability, reconciliation and reporting should be designed around UGX first.
- **Status:** APPROVED by the product owner on 2026-12-23.

### D03 — Membership billing model

- **Question:** What does a member buy?
- **Recommended starting point:** Fixed-duration access pass for the first release, with a clear start/end date and no automatic renewal. This avoids introducing recurring-payment retry, cancellation and mandate complexity before the payment provider and support process are proven.
- **Options:** Fixed-duration pass; recurring subscription; both.
- **Consequences:** Renewal lifecycle, payment retries, cancellation timing, provider mandate support and entitlement period creation.
- **Status:** OPEN — recommendation only.

### D04 — Offer structure

- **Question:** How many offers can one creator publish?
- **Recommended starting point:** One active offer per creator in v1, with immutable offer versions and one entitlement granting access to all eligible published library videos. A creator can draft a replacement version without retroactively changing an existing member's paid terms.
- **Options:** One active offer; multiple tiers/plans.
- **Consequences:** Catalogue UX, schema complexity, entitlement scope and creator support.
- **Status:** OPEN — recommendation only.

### D05 — Price and commercial split

- **Questions:** Who sets the price? What platform fee applies? How are payment-provider fees treated? What share is allocated to the creator?
- **Recommendation:** Creator-set price within platform-enforced minimum/maximum bounds; disclose the gross price, applicable fees and creator allocation before purchase. Do not hard-code rates until unit economics and payment-provider costs are known.
- **Required decisions:** Price limits; platform fee model; fee calculation order; provider-fee treatment; creator share; rounding; refund allocation.
- **Status:** OPEN — blocks checkout disclosures and financial ledger activation.

### D06 — Payment provider

- **Question:** Which provider(s) collect member payments and support refunds/webhooks/reconciliation and creator payouts?
- **Recommendation:** Compare providers on Uganda availability, mobile-money/card coverage, settlement, fees, signed webhook support, idempotency, refunds, disputes, merchant onboarding and payout rails. Select only after a small technical integration review.
- **Do not assume:** A successful browser redirect or client screenshot proves payment. Only verified provider evidence or an explicitly approved, audited reconciliation can activate access.
- **Status:** OPEN — blocks real checkout and payment activation.

### D07 — Cancellation, refunds and disputes

- **Questions:** When does cancellation take effect? Are unused periods refundable? What happens after chargeback or provider dispute?
- **Recommended starting point:** For a fixed-duration pass, cancellation stops any future purchase/renewal but does not shorten an already-paid period by itself. Refunds and disputes follow a published, jurisdiction-reviewed policy; confirmed refund/reversal or dispute action must trigger the explicitly approved entitlement transition.
- **Required decisions:** Refund window; partial refunds; accidental purchase; duplicate payment; provider dispute statuses; evidence and appeal route.
- **Status:** OPEN — legal/business approval required.

### D08 — Grace period and failed renewal

- **Question:** Is access retained after a recurring renewal payment fails?
- **Recommendation:** If v1 uses fixed-duration passes, do not add a grace period; access ends at the paid-through timestamp. If recurring billing is selected, decide a grace period and retry schedule explicitly.
- **Status:** OPEN — depends on D03 and D06.

## 3. Media and infrastructure decisions

### D09 — Telegram operating mode

- **Question:** Is Telegram used through the hosted Bot API, a self-hosted Bot API server, or only as archive behind a separate delivery system?
- **Recommendation:** Treat Telegram as private origin/archive only. The application gateway remains the only client-facing media delivery path. Select hosted versus self-hosted mode only after testing real file sizes, upload/download behavior, concurrency, operational cost and range/seek compatibility.
- **Non-negotiable:** No Telegram bot token, channel ID, file ID or Telegram file URL reaches a client.
- **Status:** OPEN — media PoC required.

### D10 — Media delivery and gateway

- **Question:** Does the protected gateway stream from Telegram directly, use a separate cache/object store, or use another media delivery service?
- **Recommendation:** Build the proof of concept around an authenticated gateway with per-request entitlement checks. Compare direct origin proxying with a private cache/object store on startup latency, Range support, concurrency, revocation, bandwidth cost and deletion guarantees.
- **Non-negotiable:** No public or reusable media URL; authorize every Range/segment and download request.
- **Status:** OPEN — do not choose delivery cache from theory alone.

### D11 — Hosting and operating budget

- **Question:** What monthly operating budget and availability expectation can be committed?
- **Recommendation:** Keep Supabase for identity and application database. Use a persistent service for control-plane/gateway and dedicated media workers; a small VPS may be a pilot candidate, but select provider/size only after a measured PoC and capacity estimate. Do not stream long videos through Supabase Edge Functions.
- **Required decisions:** Monthly budget ceiling; preferred region; backups; uptime expectation; who responds to incidents; bandwidth/egress allowance.
- **Status:** OPEN — blocks final hosting topology.

### D12 — Upload constraints and quotas

- **Questions:** Maximum source file size, video duration, supported formats/codecs, creator storage quota, monthly upload quota and concurrent upload count?
- **Recommendation:** Start with one upload per session and one approved mobile playback profile. Choose exact limits only after profiling representative Android devices/network conditions and estimating storage/egress. Validate actual media bytes server-side; never trust browser MIME type or claimed duration.
- **Status:** OPEN — media profiling required.

### D13 — Download policy

- **Question:** Can members download library videos?
- **Recommended starting point:** Downloads disabled by default, controlled per video by its creator. A download is permitted only if both the creator's per-video switch and the member's current entitlement authorize it. Explain that an authorized download can be copied or redistributed.
- **Status:** OPEN — recommendation only.

### D14 — Publication and content review

- **Question:** Are videos published automatically after processing or reviewed first?
- **Recommended starting point:** Manual creator confirmation/publication after server validation and processing for the initial release. Keep moderation restrictions capable of blocking publication/access.
- **Options:** Creator publishes after processing; manual platform review; hybrid risk-based review.
- **Status:** OPEN — requires operations capacity and policy.

### D15 — Playback progress and retention

- **Question:** Does Hot-noodles store member playback progress, and if so, for how long?
- **Recommendation:** Do not store detailed watch history in v1 unless resume-position UX is explicitly required. If resume is approved, store minimal private per-member/per-video progress with a clear retention and deletion policy. Never expose it publicly or to creators as an individual watch log.
- **Status:** OPEN — privacy/product decision.

### D16 — Moderation and rights operations

- **Questions:** Who reviews reports, copyright claims and urgent safety concerns? What response times and evidence retention apply?
- **Recommendation:** Define a named operational owner and escalation route before enabling paid publishing. Restrict access to case evidence; reporter identity remains hidden from creators by default. Removal must block new delivery immediately while origin/derivative deletion is retried asynchronously.
- **Status:** OPEN — operational/legal owner required.

## 4. Creator earnings and payouts — deliberately gated

Do not build a withdraw button, wallet balance or promise of payout before all of the following are approved:
- Platform fee and creator revenue share.
- Payment provider and settlement reconciliation.
- Creator identity/KYC and eligibility.
- Tax/accounting treatment.
- Payout rail, fees, thresholds, timing and failure handling.
- Refund/chargeback reserve and negative-balance policy.
- Applicable legal terms and creator agreement.

When approved, use an immutable ledger with separate pending, available, reserved and paid states. A displayed balance must be derived from ledger events, not editable profile data. This financial feature is not a prerequisite for the first protected playback proof of concept, but real creator monetization/payout promises are blocked until these decisions are complete.

## 5. Approval record

No decisions in this document are approved merely because a recommendation is shown. Record explicit approvals here with date and decision owner.

| ID | Decision | Status | Approved value | Approval date |
|---|---|---|---|---|
| D01 | Launch market | Approved | Uganda-only initial launch/pilot; architecture remains extensible | 2026-12-23 |
| D02 | Currency | Approved | UGX for the initial Uganda-only launch; financial implementation deferred | 2026-12-23 |
| D03 | Billing model | Open | — | — |
| D04 | Offer structure | Open | — | — |
| D05 | Price and commercial split | Open | — | — |
| D06 | Payment provider | Open | — | — |
| D07 | Cancellation/refund/dispute policy | Open | — | — |
| D08 | Grace period | Open | — | — |
| D09 | Telegram operating mode | Open | — | — |
| D10 | Media delivery/gateway | Open | — | — |
| D11 | Hosting and budget | Open | — | — |
| D12 | Upload constraints/quotas | Open | — | — |
| D13 | Download policy | Open | — | — |
| D14 | Publication review | Open | — | — |
| D15 | Playback progress/retention | Open | — | — |
| D16 | Moderation/rights operations | Open | — | — |

## 6. What can proceed before every decision is closed?

Safe preparatory work:
- Design a provider-neutral domain model with explicit currency and immutable plan versions.
- Write the media PoC test plan and threat model.
- Draft API contracts with provider adapters behind interfaces.
- Define RLS ownership matrices and security review checklists.
- Prototype the gateway against synthetic/private test media after explicit PoC authorization.

Blocked until approval:
- Live checkout, membership activation and recurring billing.
- Production Telegram origin and public creator uploads.
- Paid creator offer publication and payout promises.
- Production schema migrations, gateway deployment and data retention commitments.

## 7. Next gate

**D01 is closed:** the owner approved a Uganda-only initial launch/pilot on 2026-12-23. **D02 is closed:** UGX is approved as the intended currency for the initial Uganda-only launch. This records a future business rule only; payments, checkout, creator earnings, payouts, wallets and credits remain deferred until the final business-systems phase. Do not treat the remaining commercial decisions as permission to implement financial features now. Continue with non-financial product and infrastructure preparation; any media proof of concept still requires separate authorization before execution.

No production code, migrations, provider accounts, Telegram bot, services, tests or deployments are created by this register.
