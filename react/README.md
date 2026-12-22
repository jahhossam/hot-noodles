# Hot-noodles React migration

This is the parallel React + Vite migration workspace. The current production app remains at the repository root while this version is built and tested.

## Requirements
- Node.js 22.12.0 or newer
- npm

## Run locally
1. Open the `react` folder in your editor.
2. Copy `.env.example` to `.env.local`.
3. Run `npm install`.
4. Run `npm run dev` and open the local URL printed by Vite.

The Supabase publishable key in the example file is designed for browser use. Never add a Supabase secret or service-role key to this frontend.

## Current migration checkpoint
- React 19 + Vite 8 project structure
- Existing Hot-noodles Supabase project connection
- Existing email/password sign-in and sign-out
- Profile loading
- Feed, Following, Saved and Discover read views
- Locked-image state and signed image URLs for images the current user may access
- Member search and follow/unfollow
- Like and unlike actions with in-place counts
- Save and unsave bookmarks
- Comment loading, posting and owner-only deletion
- Free boost action through the existing `boost_post` RPC, including unlock-state updates
- Public member profiles with moment previews, follower/following counts and follow controls
- Secure photo publishing through the existing media upload and finalization Edge Functions
- Profile editing for display name, username and bio
- Owner-only caption editing, boost-target editing and post deletion with media cleanup checks
- Supabase Realtime synchronization for like counts and post unlock/boost updates

## Deployment
GitHub Actions builds with `VITE_BASE_PATH=/hot-noodles/react/` for the GitHub Pages subpath. Other hosts default to `/`, so a separate Vercel preview can run from the `react` directory without changing the live root app. For Vercel, use `react` as the project root, `npm run build` as the build command, `dist` as the output directory, and set `VITE_SUPABASE_URL` plus `VITE_SUPABASE_PUBLISHABLE_KEY` as environment variables.

## Application architecture foundation
- React Router uses `HashRouter` so nested routes work on GitHub Pages without server rewrite rules.
- Current navigation routes are `#/feed`, `#/following`, `#/saved` and `#/discover`.
- TanStack Query is installed and its shared `QueryClientProvider` is configured. Feed, comments, member profiles and mutations use TanStack Query hooks and cache invalidation. Some short-lived UI state remains local to components.
- Supabase authentication and the current user's profile are managed by `AuthProvider` / `useAuth()`.
- Tailwind CSS v4 is configured through the Vite plugin. Existing styles remain in place during the gradual UI migration.
- The shared providers are mounted once at the application root in `src/main.jsx`.

The architecture boundary is: Supabase remains the persistent source of truth; TanStack Query owns server-data caching; Auth Context owns session/profile state; components own short-lived interaction state.
