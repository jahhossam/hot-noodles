# Hot-noodles Screen-by-Screen UX Journey Audit

**Baseline:** production main at 72411fa096460024f81a91ac689573ff64cbd93b  
**Purpose:** document current user journeys and source-confirmed navigation/interaction gaps before making Phase 1 changes.  
**Testing:** deliberately not performed.

## 1. Authentication journey

### Current path
1. Visitor opens the app.
2. Chooses sign in, create account, or forgot password.
3. Sign-up collects display name, email, password and confirmation.
4. If email confirmation is required, the visitor follows the email link and then signs in.
5. Password recovery sends an email link, opens the recovery screen, and allows a new password.

### Source-confirmed state
- Email/password auth is implemented.
- Password reset and recovery are implemented.
- No social sign-in providers or multi-factor setup UI were found.
- No onboarding journey for interests, profile completion, suggested accounts, or feed preference collection was found.

### UX work
- Map post-sign-up confirmation and first-login states.
- Add a purposeful first-session onboarding journey after the core feed/profile experience is defined.
- Keep auth provider expansion separate from the UX shell work.

## 2. Main application shell and navigation

### Current path
- Header brand returns to Home.
- Header Create opens the composer.
- Notification bell opens the notification panel.
- Header account avatar opens the current user's profile.
- Header Edit Profile opens the profile editor on desktop.
- Header Sign Out signs out.
- Desktop sidebar exposes Home, Following, Saved and Discover.
- Mobile bottom navigation exposes Home, Following, Create, Saved and Discover.
- Mobile horizontal swipes can move between the four primary sections.
- Member profiles are opened as /profile/:id and retain their originating route for Back.

### Source-confirmed issues
**High priority — mobile account controls are hidden without replacement in production.**
- At mobile widths, CSS hides the Edit Profile and Sign Out header buttons.
- The own-profile page has no replacement Edit Profile or Sign Out controls.
- The account avatar still opens the own profile, but the profile page does not expose the profile editor.
- A focused fix is staged in draft PR #7: a mobile account menu exposes Your profile, Edit profile and Sign out. It is not in production until reviewed and merged.

**Profile-route dismissal gap**
- The member profile is a route destination, not a modal dialog. It has a visible Back control and preserves the originating section in route state.
- The staged PR #7 update also makes Escape return from a member profile to its originating section, with the same safe fallback as the Back control. Nested modal dialogs retain priority because their shared dialog handler captures Escape first.
- Browser Back remains available through normal router history.

**Settings and account privacy — staged in draft PR #7**
- A dedicated `/settings` route is staged, reachable from the desktop sidebar and mobile account menu.
- The page exposes profile identity, Edit profile and Sign out.
- A Private account control is staged with backend enforcement: private profiles keep basic identity discoverable, while published posts, galleries, follower/following lists, and aggregate profile boost totals are restricted to the owner and approved followers.
- New follows to private accounts use pending requests. Owners can accept or decline requests; requesters can cancel. Public accounts retain immediate follow behavior.
- Supabase RLS, a caller-context feed view, and the signed-media authorization helper enforce the audience boundary. The migration must be applied before the React release.
- Appearance, accessibility, security and notification preferences remain future work. Notifications are still deferred.
- Nothing is available in production until PR #7 is reviewed and merged and its database migration is deliberately applied.

**Remaining navigation gaps**
- Swipe navigation is an additional shortcut; it should not be the only discoverable way to change sections.
- Profile back navigation needs to preserve the source section and browser history consistently across every entry point.

### Phase 1 actions
1. Restore mobile access to profile editing and sign out through a clear account menu or equivalent account surface.
2. Define the settings entry point and structure before adding many settings screens.
3. Audit every profile entry point and Back/close/history behavior.
4. Ensure section navigation remains discoverable without relying on gestures.

## 3. Feed and post journey

### Current path
1. User enters Home, Following or Saved.
2. The feed loads published photo posts in pages.
3. User can open the author's profile.
4. User can tap the image to open the fullscreen photo viewer.
5. User can like, boost, comment, or save using the post action row.
6. The owner can open a post menu to edit caption, edit a locked post's target, or delete the post.

### Source-confirmed issues
- The image itself opens the photo viewer; it does not boost.
- Boost is a separate button below the media.
- Boost, like and save controls disable while their respective requests are pending. Their visible totals/state update after the server response rather than immediate optimistic feedback.
- No share action was found on the post card or viewer.
- No report, hide, mute-author or block action was found.
- No post-detail route exists; comments are expanded inline.
- No feed recommendation/ranking layer exists in the current query/view.
- The owner menu contains basic edit/delete actions but no archive, audience change, or post insights interface.
- Locked media presents a lock/progress treatment; the eligibility and interaction rules for tapping locked previews need an explicit product specification.

### Phase 1 actions
- Standardize action feedback and error recovery.
- Define post menu/action hierarchy and action availability by post ownership and visibility.
- Design share, report, hide and block capabilities in the product roadmap (not all need to ship in the first UX patch).
- Keep the tap-anywhere boost redesign in Phase 3 so its gesture does not conflict with opening/viewing media.

## 4. Boost journey

### Current path
- A non-owner taps the explicit Boost button.
- The client calls the boost_post RPC with a fresh UUID idempotency key.
- The database records one confirmed in_app contribution unit and returns aggregate totals.
- The client updates the cached post after the RPC succeeds.

### Source-confirmed limitations
- No tap-anywhere gesture or heart animation exists.
- The UI disables the Boost button during an in-flight request, preventing rapid successive taps on that card.
- No optimistic boost count/animation exists.
- No wallet, token balance, or user transaction history is exposed.
- The current implementation does not provide a client queue/batch protocol for high-frequency taps.

### Phase 3 design gate
Specify one tap = one accepted boost unit, tap eligibility, token/free contribution rules, queueing, idempotency, server reconciliation, and animation behavior before implementation.

## 5. Comments journey

### Current path
- User expands comments under a feed card.
- The app loads comments and author profiles.
- User can add a comment.
- A user can delete their own comment.

### Source-confirmed issues
- Production query sorts ascending and limits to 100, so it returns the earliest 100 comments rather than the latest 100.
- There is no older/newer comment pagination.
- The displayed post comment count is updated from the loaded comment array length, so it can under-report when there are more than 100 comments.
- No replies/threading, comment likes, edit-comment flow, pinning, or comment reporting were found.

### Phase 1/2 actions
- Correct the initial comment window and authoritative total count.
- Add pagination and clear loading/retry states.
- Decide whether replies are required for the intended product; do not assume group/chat functionality.

## 6. Discover journey

### Current path
- Discover loads people ordered by account creation time.
- Search filters people by username/display name and posts by caption.
- Follow/unfollow is available on person cards.
- Matching posts appear only while a search term is present.

### Source-confirmed issues
- The default Discover landing does not show recommended posts.
- No topic/interest discovery, trending content, suggested accounts based on relationships, or personalised recommendations were found.
- Search has no explicit filter tabs or sorting controls.
- Discover follow actions wait for the mutation response and are not optimistic in the production community action hook.

### Phase 2 actions
- Define Discover as a destination for finding people and photo moments, not merely a search form.
- Add recommendation and content diversity rules.
- Define search filters and result navigation.

## 7. Profile journey

### Current path
- User opens a profile from the header, feed author, discover person, or notification actor.
- Profile shows avatar, display name, username, optional bio, follow action, moment/follower/following/boost statistics and a paginated gallery.
- User opens a gallery item in the fullscreen viewer.
- Back returns to the originating section.

### Source-confirmed gaps
- No cover/banner image.
- No verification badge or application status.
- No profile badge framework.
- No profile sharing action.
- No profile theme customization or profile links.
- No profile privacy controls in the editor.
- No dedicated profile tabs or creator tools.
- Gallery items do not expose the same like/boost/comment/save action surface as feed cards.
- Own profile does not expose Edit Profile in its page content, which compounds the mobile access gap.

### Phase 4 actions
Expand profile capability after core navigation and interaction paths are consistent.

### Planned profile additions
- **Gallery collections:** profile owners can create named collections from their existing published photo posts, choose a cover, order collections/posts, and manage membership. Collections are a profile-gallery organization feature only; they do not create shared spaces, groups or chatrooms.
- **Icon-only social links:** owners can attach supported TikTok, WhatsApp, Telegram, Instagram and other approved service links. The public profile renders only recognizable app icons as functional tap targets—no visible service name, handle or URL text. Icons need accessible names for assistive technology, validated destinations, app/deep-link handling with safe web fallback, and privacy-aware visibility.
- **Private creator video library:** a distinct profile section titled **Download my private videos** displays thumbnails first and fetches the selected long video only when opened. Playback/download access is restricted to the creator and currently entitled exclusive members, not all followers. A creator-controlled download permission is enforced server-side. Telegram private-channel storage is the requested option to evaluate, not an approved architecture: keep bot credentials and Telegram file references server-side, validate long-video streaming/seek/file-size limits, and use a protected delivery gateway. Membership entitlements, billing lifecycle, revocation, privacy, moderation and storage/deletion rules must be specified before implementation.
- The private video library is persistent media and must remain separate from the ephemeral View Once status system. Neither feature may put video cards or autoplay into ordinary photo feeds.

## 8. Composer and post management journey

### Current path
- Create opens a modal.
- User selects one image (JPEG, PNG, WebP, AVIF or GIF, up to 50 MB), adds a caption, chooses public or locked access, optionally sets a boost target, then publishes.
- Owner can edit caption, edit locked target or delete the post.

### Source-confirmed gaps
- No draft-save/recovery UI or scheduled publishing.
- No multi-image carousel (not assumed required; keep the product picture-only).
- No explicit audience/privacy matrix beyond current public/locked post and personal-room visibility model.
- Upload progress is represented by a general uploading/publishing state in the production composer, not detailed stage-by-stage progress.
- Post deletion currently includes client-side media cleanup logic; coordinated server-side cleanup is staged in PR #4 and is not active.

### Phase 1/3 actions
- Improve composer stage clarity and recoverability.
- Specify audience/access semantics before adding more visibility options.
- Treat media cleanup and account-deletion staged infrastructure as a separate approved rollout.

## 9. Photo viewer journey

### Current path
- Tapping an unlocked photo opens the fullscreen viewer.
- Viewer shows the image and caption, offers Download, and closes via close button or backdrop.
- The shared dialog accessibility hook handles focus and background scroll behavior.

### Source-confirmed gaps
- No next/previous photo navigation.
- No share action.
- No like/boost/comment controls in the viewer.
- No zoom/pan interaction was identified in the component.
- The viewer does not currently provide a boost-on-tap interaction.

### Phase 1/3 actions
- Define consistent viewer navigation and action affordances.
- Coordinate the viewer gesture model with tap-anywhere boost so image viewing remains predictable.

## 10. Notifications journey — deferred

### Current path
- Notification bell opens a panel with the latest 30 notifications and unread count.
- User can mark one or all as read.
- Selecting a notification marks it read and opens the actor's profile.

### Source-confirmed gaps
- Notification navigation does not open the referenced post or comment, despite storing post/comment IDs.
- No boost, verification, badge, wallet or moderation notification types are currently defined.
- Notification feature work is deliberately deferred until finishing touches, per product decision.

Do not implement notification enhancements during Phase 1 unless the owner explicitly reopens the deferred work.

## 11. Settings and account management journey

### Current path
- Profile editor is a modal.
- Sign out is a header action on desktop.
- Password recovery is available from the auth screen.
- Account deletion UI is staged in PR #4, not active in production.

### Missing capabilities
- Dedicated settings centre.
- Appearance/theme preferences.
- Privacy controls.
- Security/session management surface.
- Account data/export controls.
- In-app account deletion in the current production baseline.

## 12. Phase 1 implementation order

1. **Mobile account access:** make Edit Profile and Sign Out discoverable and reachable on mobile; create a coherent account menu.
2. **Navigation consistency:** standardize profile entry, return, browser Back/Forward, and overlay close behavior.
3. **Settings entry architecture:** establish a settings centre shell without implementing the full appearance system yet.
4. **Action feedback audit:** identify actions that wait on network before showing a response; add safe optimistic feedback where the server contract supports rollback/reconciliation.
5. **Post and viewer action architecture:** establish consistent action availability and navigation without conflicting with future boost gestures.
6. **Journey checklist:** record all remaining UX acceptance criteria before moving to feed algorithm work.

## 13. Explicitly not done in this audit

- No tests were run.
- No production code was changed.
- No database schema or data was changed.
- No Edge Functions were deployed.
- No draft PRs were merged.
