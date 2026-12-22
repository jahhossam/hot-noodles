# Hot-noodles 🍜

Hot-noodles is a mobile-first photo-sharing community backed by the existing Supabase project.

## Production architecture

- React 19 + Vite frontend.
- React Router with hash-based routes for GitHub Pages compatibility.
- TanStack Query for server-state caching and cache updates.
- React Context for the authenticated user and profile.
- Tailwind CSS v4 alongside the existing application styles.
- Supabase Auth, Postgres, Realtime, private Storage, and existing Edge Functions.

## Existing product behavior

- Email/password sign-in for registered test accounts.
- Public community feed, Following, Saved, and Discover.
- Profiles, likes, comments, follows, bookmarks, and free boosts.
- Locked images remain hidden until the collective boost target is reached; unlocking is permanent.
- Owners can edit captions, change boost targets, and delete their own posts.
- Photo uploads use the existing `media-upload-url` and `media-finalize` Edge Functions.
- Signed media URLs are requested through the existing `media-url` Edge Function.

## Backend safety

Supabase project: `uqtrujlkxkvercdcdwml`

The frontend uses only the Supabase publishable key. Never put a Supabase secret or service-role key in this repository. The React migration does not require database resets, table recreation, or policy changes.

## GitHub Pages deployment

The production deployment workflow builds `react/` and publishes `react/dist` to GitHub Pages at:

`https://jahhossam.github.io/hot-noodles/`

The Vite base path is `/hot-noodles/`; React Router uses hash URLs so direct navigation and refreshes do not require server rewrite rules.

## Local development

1. Open the `react` directory.
2. Copy `.env.example` to `.env.local`.
3. Install dependencies with `npm install`.
4. Run `npm run dev`.

Required environment variables: `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
