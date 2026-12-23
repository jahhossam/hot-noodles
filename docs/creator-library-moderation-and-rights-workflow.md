# Hot-noodles Creator Library — Moderation, Reporting and Rights Workflow

**Status:** Proposed product, safety and operations contract; documentation only  
**Parent roadmap:** Phase 7 — Private creator video library  
**Related documents:**
- `docs/creator-library-experience.md`
- `docs/creator-library-audience-access-rules.md`
- `docs/creator-library-telegram-gateway.md`
- `docs/creator-membership-entitlement-lifecycle.md`

This document defines how members report private library videos, how creators manage content concerns, and how the platform handles safety, copyright and other rights complaints. It does not implement moderation tooling, legal intake, takedown automation or administrator controls.

## 1. Principles

1. Private library access is not immunity from platform rules, moderation or lawful rights claims.
2. Reporting must be available to an entitled viewer without exposing the reporter's identity to the creator or other members by default.
3. A report is a review signal, not proof that a violation occurred.
4. Creators may manage their own content, but cannot dismiss platform safety decisions or legal takedown requirements.
5. Platform moderators must have narrowly scoped, audited access to reported content when necessary for review.
6. Do not expose reporter identity, member lists, viewing history or private messages to other members.
7. Preserve only the evidence and records needed for review, appeal, legal compliance and audit; apply retention limits.
8. Do not publicly identify a complainant, accused creator or reported member in product surfaces.
9. Do not promise absolute confidentiality where disclosure may be legally required or necessary to investigate a serious safety issue.
10. A moderation decision must not be treated as a payment-provider refund decision. Content access, membership entitlement and payment disputes are related but distinct workflows.

## 2. Reporting entry points

An authenticated viewer with access to a library item may report it from:
- The video detail/player menu.
- The library item menu.
- A relevant account safety/help surface.

A report form should request:
- Reason category.
- Optional explanation.
- Optional time range or timestamp within the video.
- Optional supporting evidence that the reporter is authorized to submit.
- Confirmation that the report is made in good faith.

Initial reason categories:
- Sexual exploitation or abuse.
- Child safety concern.
- Non-consensual intimate imagery or privacy violation.
- Harassment, threats or targeted abuse.
- Violence or credible threat.
- Self-harm or dangerous activity.
- Hate or extremist content.
- Copyright or other intellectual-property concern.
- Impersonation or identity misuse.
- Scam, fraud or misleading content.
- Other policy concern.

Do not require a reporter to identify a specific legal statute or correctly classify the issue. The platform triage team owns final categorization.

A reporter must not be able to submit a report for a video they cannot access by guessing its identifier. Public profile or offer reporting may use a separate surface that does not reveal private library item details.

## 3. Report privacy and abuse controls

- The creator must not see the reporter's identity by default.
- Other members must never see reports or reporter details.
- Report details are visible only to authorized moderation staff and narrowly scoped systems.
- Do not include report text, private video content or identifying details in analytics events.
- Rate-limit report creation and apply abuse detection, but do not block urgent child-safety or imminent-threat reports behind ordinary friction.
- Permit a reporter to submit additional information to an existing case without creating duplicate cases.
- Repeated identical reports may be grouped for triage while retaining independent reporter records.
- Do not reveal whether another person has reported the same content.
- Do not promise anonymity against lawful process or exceptional safety escalation.

## 4. Triage and case lifecycle

Proposed case states:

`submitted → triaged → under_review → actioned | no_violation | needs_information → appealed → closed`

Additional terminal or exceptional states may include `duplicate`, `withdrawn` and `referred`.

Each case should record:
- Immutable case ID.
- Report category and submitted explanation.
- Reporter account reference, access restricted.
- Reported creator and item references.
- Submission and state-transition timestamps.
- Assigned reviewer or queue.
- Evidence references and integrity metadata.
- Applicable policy version.
- Decision, rationale and action scope.
- Appeal state and reviewer.
- Retention/deletion schedule.

Case state changes and moderation actions require append-only audit events. Ordinary users must not be able to edit or delete case history.

## 5. Risk-based response

Use severity-based triage rather than treating every report identically.

### Urgent safety concerns

Examples include child sexual exploitation, non-consensual intimate imagery, credible imminent threats and other severe harm.

- Route to a restricted urgent-review queue.
- Apply immediate protective restrictions when the applicable safety policy and available evidence justify them.
- Preserve only necessary evidence under controlled access.
- Escalate to trained reviewers and appropriate authorities where legally required.
- Do not notify the reported creator with sensitive reporter details or investigative information.
- Follow applicable legal reporting and preservation obligations.

### High-priority concerns

Examples include credible harassment, threats, privacy violations, impersonation or serious fraud.

- Prioritize human review.
- Consider temporary visibility or access restrictions when necessary to prevent ongoing harm.
- Record the reason, scope and review deadline for any temporary restriction.
- Notify affected parties only when doing so does not create safety, evidence-preservation or legal risks.

### Standard policy concerns

- Queue for normal review.
- Keep the content available unless policy or risk justifies a temporary restriction.
- Provide status updates without revealing internal reviewer notes or other reporters.

These are workflow categories, not a substitute for a detailed platform safety policy or jurisdiction-specific legal advice.

## 6. Available moderation actions

Depending on policy, evidence and severity, authorized staff may:
- Take no action and close the report.
- Request additional information.
- Issue a creator warning or educational notice.
- Restrict discovery or library visibility.
- Temporarily disable playback or downloads.
- Remove a specific video or derivative.
- Restrict a creator's upload capability.
- Suspend or terminate an account under the platform's account-enforcement policy.
- Preserve evidence or refer a matter for specialist/legal review.

Actions should be proportionate and scoped to the affected content or account. A report against one video should not automatically remove unrelated videos.

For every action, record:
- Policy basis.
- Evidence reviewed.
- Action and affected object(s).
- Effective time and any expiry/review time.
- Decision-maker or authorized system.
- Appeal eligibility and deadline where applicable.

## 7. Creator response and appeal

Creators should receive a concise notice when content is restricted or removed, unless notice would create a safety, legal or evidence-preservation risk.

The notice should explain:
- Which item or account capability was affected.
- Whether the action is temporary or final.
- The general policy or rights basis.
- What the creator can do next.
- Whether an appeal is available and the submission window.

Do not disclose:
- Reporter identity or contact information.
- Other members' private activity.
- Internal detection signals or confidential reviewer notes.
- Sensitive details that could endanger a reporter or compromise an investigation.

Creators may appeal eligible moderation decisions through a structured process:
1. Submit an explanation and relevant evidence.
2. Receive a case reference.
3. Have the appeal reviewed by a person who was not the sole original decision-maker where practical.
4. Receive the appeal outcome and concise rationale.
5. Have restored content rechecked for entitlement, publication state and media-delivery authorization.

An appeal does not automatically restore access or suspend an urgent safety restriction. A successful appeal should reverse the relevant restriction and restore eligible access without reviving expired memberships or deleted user accounts.

## 8. Copyright and intellectual-property complaints

A rights complaint should capture enough information for a meaningful review without requiring the complainant to publish personal information publicly.

Intake fields may include:
- Rights-holder or authorized representative name.
- Contact method.
- Identification of the protected work.
- Identification of the allegedly infringing library item, using a URL or platform item reference where available.
- Explanation of the claimed rights and basis for the request.
- Good-faith statement.
- Accuracy/authority declaration appropriate to the applicable jurisdiction.
- Electronic signature or equivalent attestation where required.

Do not present this form as a legally sufficient notice in every country. Legal counsel must review required declarations, counter-notice rules, response windows, repeat-infringer policy and local obligations before launch in each target market.

### Copyright complaint workflow

1. Receive the complaint through a dedicated rights channel.
2. Acknowledge receipt without promising a particular outcome.
3. Validate that the complaint identifies the work and reported content sufficiently.
4. Check whether the complainant appears authorized to act for the rights-holder.
5. Route incomplete or ambiguous complaints for clarification.
6. Apply a temporary restriction only where policy, evidence or applicable law justifies it.
7. Preserve relevant case records and the minimum necessary evidence.
8. Notify the creator when legally and safely appropriate, with enough information to understand and respond.
9. Allow a response or counter-notice where required by applicable law and platform policy.
10. Review the response and determine whether to restore, maintain restriction, remove or escalate.
11. Record the decision, legal basis, notices and timestamps.
12. Close the case according to the retention schedule.

Do not automatically remove content solely because a message contains the words “copyright” or “DMCA”. Do not automatically reject a complaint because the creator claims to own the content. Human review and jurisdiction-aware handling are required.

## 9. Counter-notice and restoration

Where applicable law provides a counter-notice or restoration process:
- Explain the process and required information to the creator.
- Validate completeness and route to trained staff.
- Do not expose the complainant's private contact details beyond what law requires.
- Observe statutory waiting periods and exceptions before restoring content.
- Keep the item restricted while a legally required hold applies.
- If restored, verify the creator still owns the item, the account is eligible, and no separate safety or policy restriction remains.
- Record restoration reason, timestamp and reviewer.

The exact process, deadlines, disclosures and legal consequences depend on the governing jurisdiction and must be approved by counsel before launch.

## 10. Content removal and media-origin deletion

When a platform decision or valid rights process requires removal:

1. Mark the item restricted/unavailable in the authoritative database immediately.
2. Deny new catalogue metadata, thumbnail, playback, Range and download requests.
3. Revoke active gateway sessions where supported.
4. Queue deletion of Telegram-origin media and all derived copies under platform control.
5. Remove thumbnails, transcodes, temporary staging files and delivery caches according to the deletion plan.
6. Retain a minimal non-public tombstone and case evidence only where needed for appeals, repeat-abuse controls, legal obligations or audit.
7. Verify deletion jobs and retry failures.
8. Do not claim deletion from backups or third-party systems until the relevant retention/expiry process has actually completed.

The gateway must not allow an origin Telegram file to remain playable merely because database metadata was removed. Authorization must fail closed if the item is restricted, removed or under a blocking review hold.

## 11. Creator/member privacy boundaries

- A creator can see their own content status and notices, but not who reported it.
- A member can see only their own submitted report status, not other reports.
- Members cannot inspect creator enforcement history.
- Creators cannot inspect private membership lists as part of a report.
- Moderators receive only the data needed for their assigned case.
- Access to sensitive reports, private media and evidence must be logged.
- Do not expose reporter or accused-party details in push notifications, email subject lines, public profile surfaces or analytics.
- Any legally required disclosure must be handled through a restricted process and recorded.

## 12. Repeat infringement and account enforcement

A repeat-infringer policy must be defined before monetized creator-library launch.

It should specify:
- What constitutes a confirmed infringement finding.
- How warnings and strikes are counted.
- Which actions expire and which remain in the record.
- How mistaken or reversed decisions are removed from strike calculations.
- How creators can appeal.
- What thresholds trigger upload restrictions, suspension or termination.
- How associated accounts and attempted circumvention are handled lawfully and proportionately.

Do not invent a numeric strike threshold in implementation. Do not treat unreviewed reports as confirmed strikes. Legal counsel must review the policy and applicable safe-harbor obligations in target markets.

## 13. Retention and evidence handling

Define a retention schedule before enabling reports:
- Unsubstantiated reports: retain only as long as needed for abuse prevention, appeals and operational review.
- Closed moderation cases: retain according to a documented policy and applicable law.
- Copyright notices and counter-notices: retain as required by applicable law and dispute handling.
- Severe safety evidence: restricted retention with specialist/legal guidance.
- Deleted media: remove operational copies promptly, subject to lawful preservation holds and backup expiry.
- Audit events: append-only, access controlled, with defined retention and deletion rules.

Evidence handling requirements:
- Restrict access by role and case assignment.
- Record access to sensitive media/evidence.
- Preserve original submission metadata and integrity hashes where appropriate.
- Do not duplicate sensitive video files into general-purpose support tools.
- Do not use reported private content for unrelated analytics, model training or promotional purposes.
- Never place private media bytes, Telegram credentials or origin URLs in ordinary application logs.

## 14. Operational readiness requirements

Before release, the platform needs:
- A published content and safety policy.
- A staffed moderation ownership model and escalation path.
- A jurisdiction-reviewed copyright/rights notice process.
- Clear response-time targets based on severity and actual staffing.
- Secure reviewer authentication and least-privilege access.
- Audited moderation actions and evidence access.
- A reliable restriction/revocation path across catalogue, thumbnail, playback, Range and download endpoints.
- A tested deletion queue for Telegram origin and derived media.
- Appeal handling and reversal behavior.
- A documented incident process for failed takedowns or leaked private media.

Do not launch reporting promises or response-time SLAs that the team cannot operationally meet.

## 15. Acceptance criteria

- An entitled viewer can report a private library item without the creator learning their identity by default.
- A report cannot be created by guessing an inaccessible private item ID.
- Reports and evidence are visible only to authorized reviewers and the reporter's own status view.
- Severe safety reports have a restricted escalation path.
- Moderation actions are auditable, proportionate and scoped.
- Creators receive useful notices and eligible appeal paths without reporter details.
- Copyright intake collects sufficient information for review and is not represented as universally legally sufficient.
- Counter-notice/restoration behavior is jurisdiction-aware and reviewed by counsel.
- Restricted or removed content is blocked across metadata, thumbnails, playback, Range and downloads.
- Telegram origin and derived copies are queued for deletion, with failures visible to authorized operators.
- Reports are not automatically treated as proof or as confirmed repeat-infringer strikes.
- Private member lists, viewing history and reporter identities remain protected.
- No group, chatroom or public comment surface is introduced.

## 16. Decisions requiring owner and legal approval

1. Target launch jurisdictions and applicable copyright notice/counter-notice procedures.
2. Named moderation owner, staffing and escalation coverage.
3. Severity categories and operational response targets.
4. Whether creator notice is delayed for any classes of safety or legal case.
5. Appeal window and independent-review requirements.
6. Repeat-infringer policy and thresholds.
7. Evidence, case, audit and backup retention periods.
8. Which trusted reviewers may access private video evidence and under what safeguards.
9. Whether a third-party moderation or rights-intake provider is used.
10. Whether content may be temporarily restricted on receipt of a sufficiently complete rights complaint, pending human review.

Do not silently convert these proposals into production behavior. No admin panel, moderation tooling, legal notice form, database migration, code, tests, payment changes, deployment or PR merge is authorized by this document.
