# Hot-noodles React application

## Stack

- React 19 + Vite 8
- React Router (HashRouter for GitHub Pages)
- TanStack Query for server-state caching and mutations
- Auth Context for the current session and profile
- Tailwind CSS v4 with the retained application styles
- Supabase as the existing backend and source of truth

## Features carried forward

- Existing email/password sign-in and sign-out
- Profile loading and editing
- Community feed, Following, Saved and Discover
- Member search, public member profiles and follow/unfollow
- Likes, comments, bookmarks and free collective boosts
- Locked-image access and permanent unlock behavior
- Owner-only caption editing, boost-target editing and post deletion
- Secure photo publishing through the existing media upload/finalization Edge Functions
- Realtime updates for likes and post boost/unlock state

## Backend compatibility

The application connects to the existing Hot-noodles Supabase project. It does not recreate or migrate tables, reset data, alter RLS policies, or replace Edge Functions. Upload requests retain the existing request fields and storage flow. The browser contains only the Supabase publishable key; never add a service-role key.

## GitHub Pages production build

The deployment workflow builds from this directory and publishes `dist` to the repository's GitHub Pages root.

- Production URL: `https://jahhossam.github.io/hot-noodles/`
- Vite base path: `/hot-noodles/`
- Build command: `npm run build`
- Output directory: `dist`
- Node.js: 22

## Local development

1. Copy `.env.example` to `.env.local`.
2. Run `npm install`.
3. Run `npm run dev`.

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local`.
