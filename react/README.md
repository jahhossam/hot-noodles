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

Post creation, profile editing, post editing/deletion, boost-target editing, realtime updates and public profile detail interactions are being migrated in later checkpoints. They remain available in the existing production app until parity is verified.

## Deployment
The Vite base path is currently set to `/hot-noodles/react/` so a future preview can coexist with the current root app. Change it only as part of the final production cutover.
