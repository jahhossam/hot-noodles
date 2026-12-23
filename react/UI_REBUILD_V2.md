# Hot-noodles — Premium UI Rebuild V2

Status: Stages 0–5 implemented; supporting application surfaces have been visually upgraded on the V2 branch.
Working branch: `ui-rebuild-v2`

## Rebuild objective

Replace the existing presentation layer with a cohesive, premium, mobile-first social product inspired by the visual clarity and interaction quality of Instagram. This is a visual and interaction redesign, not a feature clone.

The current React application is the functional baseline. The existing interface is a reference for behavior only, not a design to preserve.

## Non-negotiable preservation boundaries

- Keep the React + Vite frontend as the only active production frontend.
- Keep the current Supabase project, schema, records, RLS policies, storage buckets, and Edge Functions unchanged during the UI rebuild.
- Preserve existing authentication, profile, feed, following, saved, discovery, post, media, comment, like, bookmark, boost/unlock, and notification behavior.
- Do not introduce groups, shared rooms, multi-account rooms, or chatrooms.
- Do not revive the old root HTML implementation as a production baseline.
- Keep GitHub Pages deployment compatibility and the existing `/hot-noodles/` Vite base path.
- Any required backend change must be identified separately and approved before implementation.

## Confirmed frontend architecture

- React 19 + Vite 8.
- React Router 7 using HashRouter for GitHub Pages.
- TanStack Query 5 for server state and cache invalidation.
- Auth Context for session/profile state.
- Tailwind CSS 4 is installed.
- Supabase JS client is already integrated.
- Existing feature logic is organized into hooks, contexts, components, and pages.

No additional styling framework or state-management dependency is required for the rebuild.

## Current screen and component inventory

| Area | Existing implementation | Rebuild intent |
|---|---|---|
| Application shell | `App.jsx`, `AppNavigation.jsx` | Replace header, desktop layout, mobile navigation, content frame |
| Authentication | `AuthPage.jsx` | Premium sign-in experience; preserve password auth |
| Feed | `CommunityFeedPage.jsx` | Content-first feed, polished loading/empty/error states |
| Post card | `PostCard` in `CommunityComponents.jsx` | Rework author row, media, caption, actions, owner menu, comments |
| Discovery | `DiscoverPage.jsx` | Search-first discovery and polished member/post results |
| Member profile | `MemberProfileModal.jsx` | Dedicated, responsive profile page and moment collection |
| Create moment | `PostComposerModal.jsx` | Guided media-first composer with upload preview and validation |
| Edit profile | `ProfileSettingsModal.jsx` | Structured account form and avatar workflow |
| Photo viewer | `PhotoViewer.jsx` | Immersive viewer with responsive controls |
| Notifications | `NotificationCenter` in `AppNavigation.jsx` | Refined activity panel and mobile presentation |
| Shared primitives | `CommunityComponents.jsx` | Avatar, post, action, comment, empty-state and media primitives |
| Global styling | `styles.css` | Consolidate into tokens, foundations, component styles and responsive rules |

The current app has one authenticated application shell with feed, following, saved and discover views, plus a dedicated profile route. Composer, profile settings, notifications and photo viewing are overlays/panels rather than separate router pages. Rebuild the actual experience without inventing new product features.

## Audit findings

### Visual-system debt

- Global styling is a large, accumulated stylesheet with many one-off selectors and repeated media-query overrides.
- Existing components use mixed visual conventions: multiple radii, borders, shadows, button treatments and text scales.
- Typography is currently DM Sans + Space Grotesk, but hierarchy and sizing are mostly manually assigned per component.
- Several controls use emoji or Unicode glyphs as icons; adopt one consistent icon system.
- Repeated welcome/marketing banner is shown above feed views, competing with actual content.
- Several labels and controls are unusually small, especially metadata, captions and action buttons.
- The desktop sidebar becomes a horizontally scrolling tab strip on mobile instead of a purpose-designed mobile navigation.
- Header actions become crowded at narrow widths and some actions disappear at the smallest breakpoint.
- Post owner actions can crowd the author row.
- Empty states use generic dashed boxes; loading and error states are mostly text-only.
- Native browser prompts/confirms are used for post caption editing, boost-target editing and deletion.
- Modal styles are shared, but the composer and profile editor need stronger task-specific layouts and mobile sheet behavior.

### Media presentation

- Feed media currently uses a fixed 4:3 frame with `object-fit: cover`; this can crop portrait or landscape photos.
- The redesign must preserve image content and aspect ratio by default, with deliberate cropping only where a thumbnail/gallery layout requires it.
- Locked media needs a polished preview treatment while preserving the existing access rules.
- Photo viewing should support safe-area insets, contain-fit media, clear controls, and robust small-screen behavior.

### Interaction and accessibility

- Standardize hover, focus-visible, pressed, disabled, pending, success and error states.
- Use semantic buttons and labels, keyboard-accessible menus/dialogs, Escape handling, and appropriate focus management.
- Ensure touch targets are comfortable on mobile.
- Prevent layout shifts while media and data load.
- Respect reduced-motion preferences.
- Keep long names, captions and counts from breaking layouts.

## Target design language

- Clean, content-led social interface with a white/near-white primary canvas.
- Deep charcoal typography, carefully restrained neutral surfaces, and a distinctive warm coral accent.
- Use accent color for meaningful actions and active states, not decorative overload.
- Premium typography with a clear display/body/metadata scale.
- Consistent spacing, radii, borders, elevation and icon sizing through design tokens.
- Media-first post design with carefully controlled content width.
- Minimal chrome; controls should be discoverable without dominating content.
- Purpose-designed mobile and desktop layouts rather than one layout merely shrinking.
- Desktop feed should remain comfortably narrow and visually balanced.
- Subtle, fast motion only where it improves feedback; no gratuitous animation.

## Responsive behavior requirements

- Mobile: compact brand/header, deliberate bottom navigation, full-width content, safe-area-aware fixed controls, mobile-friendly bottom sheets.
- Tablet: balanced content width and navigation without awkward intermediate wrapping.
- Desktop: centered content frame, stable sidebar/navigation, readable feed width, useful whitespace.
- Wide desktop: cap content width and avoid stretched cards or long text lines.
- Test at 320px, 360px, 390px, 430px, 768px, 1024px, 1280px and 1440px widths.

## Implementation sequence

1. Design tokens and global foundations.
2. Application shell, header, desktop navigation and mobile bottom navigation.
3. Feed composition and post cards.
4. Profile and discovery.
5. Composer, profile settings, comments, menus and photo viewer.
6. Notifications and all remaining states.
7. Responsive, accessibility, motion and visual polish.
8. Functional regression and production build verification.

Migrate one coherent surface at a time. Do not replace the entire stylesheet or rewrite all components in one pass.

## Definition of done for each surface

- Looks polished at mobile, tablet and desktop widths.
- Uses shared design tokens and components rather than one-off styling.
- Has complete loading, empty, error, disabled and success states where relevant.
- Has no horizontal overflow, clipped controls or overlapping content.
- Has accessible labels, focus states and keyboard behavior.
- Preserves the existing feature behavior and Supabase contracts.
- Passes the production Vite build.
- Is manually checked in the browser at representative viewport sizes before moving on.

## First implementation target

Create the shared design-token layer and foundational CSS without changing feature behavior. Then migrate the application shell to the new system. Do not start with isolated decorative changes to the feed.

## Progress log

### Stage 0 — Audit
- Completed source-level audit of the React app, routes, shared components, overlays, styles, and production build configuration.
- Recorded preservation boundaries and the full screen/component inventory.

### Stage 1 — Design foundation
- Added `src/design-system.css` with shared brand, surface, typography, spacing, shape, elevation, motion, and responsive layout tokens.
- Loaded tokens without changing existing component styles or backend behavior.

### Stage 2 — Application shell
- Replaced the crowded header with a compact, consistent brand/header action layout.
- Replaced Unicode navigation symbols with a consistent inline SVG icon set.
- Added a dedicated desktop sidebar and a fixed, safe-area-aware mobile bottom navigation with a central create action.
- Removed the repeated oversized promotional banner from section headers in favor of a compact page heading.
- Added responsive layout rules, focus-visible states, and reduced-motion handling.
- Preserved the existing route IDs and navigation actions.
- GitHub Actions React build check passed on the latest V2 branch commit.


### Stage 3 — Feed and post cards
- Reworked post cards with a clearer author hierarchy, quieter ownership marker, and a compact contextual owner menu instead of three competing header buttons.
- Replaced emoji/Unicode post actions with consistent inline SVG icons.
- Changed feed media presentation to preserve the uploaded image's natural aspect ratio by default; no forced 4:3 crop for actual photos.
- Redesigned locked-moment treatment with a refined lock visual, clearer boost progress, and improved messaging. Existing unlock logic and access rules remain unchanged.
- Redesigned post actions, boost progress, comments panel, and empty state.
- Added feed skeleton cards for the initial loading state.
- Added responsive mobile spacing and reduced-motion handling.
- No Supabase or feature data logic was changed.


### Stage 4 — Profiles and discovery
- Reworked member profiles into a clear identity hero, bio, follow action, compact statistics and a dedicated moments gallery.
- Changed profile moments into a responsive visual grid with deliberate locked/loading/error states and a clear image-view action.
- Rebuilt discovery search with an integrated search icon and clear action.
- Improved people and moment result hierarchy, profile cards, follow controls, and first-load skeletons.
- Preserved existing profile routing, follow mutations, signed-media access, pagination, and search data behavior.
- No Supabase schema, RLS, storage, or Edge Function changes.
- Latest React build check passed.


### Stage 5 — Supporting application surfaces
- Refined authentication screen hierarchy, background treatment, form controls and primary action.
- Standardized composer and profile-edit modal surfaces, responsive bottom-sheet behavior on mobile, form focus states, validation messages and action hierarchy.
- Added immediate local image preview and remove action to the moment composer; object URLs are revoked when the selected file changes or the component unmounts.
- Redesigned fullscreen photo viewer toolbar, image stage, download feedback and mobile safe-area spacing.
- Refined notification popover, unread indicators, list rows, empty/loading feedback and mobile positioning.
- Added consistent keyboard focus-visible treatment, reduced-motion handling, and interaction feedback.
- No backend, Supabase schema, RLS, storage policy, Edge Function, route, or notification data behavior changes.
- Existing upload, publish, profile save, notification read and image download operations are preserved.


### Stage 6 — Responsive and interaction consistency audit
- Corrected the 701–900px tablet grid so the sidebar and content column shrink within the available viewport instead of exceeding the frame width.
- Hardened composer/profile modal scrolling for short screens and mobile browser viewports.
- Made the notification list the flexible scroll region inside its panel, preventing the header and list from competing for a fixed height.
- Refined photo-viewer and authentication spacing on very narrow screens.
- Kept the existing React routes, feature behavior, and all Supabase/backend contracts unchanged.
- Automated build validation is required; real-device visual verification remains a separate final check.


### Final source-level UI audit
- Audited the V2 component styles, global styles, navigation breakpoints, modal layouts, and responsive rules.
- Found and fixed one additional narrow-laptop issue: the two-column shell could exceed the viewport between 901px and 1024px because the desktop columns retained fixed widths.
- Confirmed stylesheet import order applies the V2 component styles after the legacy baseline styles, so the V2 overrides take precedence.
- Confirmed the final changes are limited to React UI/CSS and documentation; no Supabase or backend contracts were changed.
- Source review cannot certify visual appearance on an actual device; automated CI verifies the production build.


### Stage 7 — Mobile horizontal section navigation
- Added touch-driven left/right navigation between Home, Following, Saved and Discover on mobile.
- Swipe gestures require a deliberate horizontal movement and are ignored when vertical movement dominates.
- Preserved native vertical page/feed scrolling with `touch-action: pan-y`.
- Gestures do not start from buttons, links, form controls, media surfaces, the photo viewer, or the notification panel; they are disabled while profile/composer/settings overlays are active.
- Swipe navigation uses the existing React Router routes, so the bottom navigation and URL remain synchronized.
- Added a short directional page-entry transition and respects reduced-motion preferences.
- No Supabase, schema, RLS, storage, Edge Function, or post behavior changes.
- Automated build verification is pending; physical-device gesture validation remains necessary before claiming Instagram-equivalent behavior.


## Stage 8 — final audit corrections
- Replaced native browser prompt/confirm dialogs for post caption editing, locked-moment boost target changes, and post deletion with a branded in-app management dialog.
- Added dialog semantics, Escape-to-close, focus restoration, Tab focus containment, body-scroll locking, inline validation, pending state, and visible mutation errors.
- Increased small mobile feed, profile, and discovery metadata/control typography for improved legibility.
- Kept all mutations on the existing callbacks and Supabase paths; no schema, RLS, storage, Edge Function, or product behavior changes.
- Automated build and source audit pending for this stage. Physical-device swipe and visual validation remain outstanding.


## Stage 9 — full interaction and mobile compatibility audit
- Added one shared modal accessibility controller and applied it to the post composer, profile editor, post-management dialog, and fullscreen photo viewer.
- Dialogs now contain keyboard focus, close with Escape when safe, restore focus to the opener, and lock both document and body scrolling while open.
- Fixed a boost-target validation defect so whole-number values are accepted and invalid decimal/text values are rejected.
- Separated per-action pending state on post cards so overlapping likes, saves, boosts, comment submissions, and comment deletions cannot clear one another's loading state.
- Added outside-click and Escape dismissal to the notification panel.
- Hardened horizontal mobile paging against multi-touch gestures and gestures that start or end on interactive controls, comment panels, media, or overlays.
- Corrected the 901–1024px shell grid so the main column can shrink instead of forcing horizontal overflow.
- Raised 8–9px microcopy/control text in the active feed, profile, shell, and overlay styles to more legible sizes.
- Added explicit button types and improved post action accessibility labels/pressed and expanded states.
- Preserved the existing React Router, Supabase queries/mutations, storage contracts, and backend behavior.
- Source checks and automated build validation are required for this stage. Real-device checks remain necessary for visual appearance, browser-specific safe-area behavior, swipe feel, file upload, downloads, and end-to-end Supabase actions.

- Preserved the originating section when opening a member profile so Back returns to the same feed/discovery context.
- Standardized shared action buttons across secondary surfaces and contained nested modal scrolling on touch devices.
- Added dynamic viewport sizing for the authentication screen.


## Stage 10 — end-to-end navigation and route consistency
- All member-profile entry points now use the same React Router helper, preserving the originating route for the profile Back action.
- The header brand/home control now navigates through React Router instead of directly mutating the browser hash.
- Added Playwright desktop and mobile browser coverage using an isolated mocked Supabase API; tests do not mutate production data.
- Navigation coverage includes Home, Following, Saved, Discover, direct route entry, unknown-route recovery, member profiles opened from feed/discovery/account/notifications, profile return, browser Back/Forward, notification Escape dismissal, composer/profile overlays, mobile bottom navigation, horizontal paging, vertical-swipe protection, profile-route swipe isolation, and narrow viewport overflow.
- CI runs the end-to-end suite on the PR. Passing browser tests validate the tested Chromium flows against mocked API responses; live Supabase data, media upload/download, realtime delivery, and physical Android browser behavior remain separate validation targets.

- The active section is now derived from the current router location (including the profile's saved origin) rather than a second synchronized state value, eliminating a one-render stale-section window during navigation.
- Returning from a member profile replaces the profile history entry, so browser Back does not unexpectedly reopen a profile the user already exited.
- The browser suite exercises both forward and reverse traversal through Home, Following, Saved, and Discover, in addition to profile deep links and source-aware return paths.

- Swipe navigation now reads the live hash route at gesture time rather than relying on a possibly stale React event closure; dialogs and the notification panel block page-level swipes.
- Sign-out clears transient overlays/search state and resets the route to Home, preventing a subsequent account from inheriting the previous account's open profile or search location.

- Repeated selection of the already-active primary section no longer creates duplicate browser-history entries; header, sidebar and mobile navigation share the same route helper.
- Opening the profile already on screen is a no-op rather than stacking the same profile route.

- The automated navigation suite now starts the built production preview (not the Vite development server), so route checks exercise the compiled deployment bundle.

- Follow mutations now invalidate the corresponding cached member-profile query as well as the Following feed, so a profile opened after following/unfollowing elsewhere cannot display stale relationship state.
- The browser suite also verifies cross-page follow and bookmark persistence/removal, unavailable-profile recovery, outside-click notification dismissal, and horizontal overflow at the narrow mobile viewport across the main routes.

- Fixed a cross-view cache collision in unsave: removing an item from Saved now filters only the Saved query cache while updating the saved-state indicator across views; the original Home/Following/Discover post remains intact.

- Missing-member responses now bypass automatic transient-error retries and immediately present the profile recovery state, while other profile load failures retain limited retry behavior.
