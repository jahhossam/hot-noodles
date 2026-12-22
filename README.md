# Hot-noodles 🍜

A mobile-first photo-sharing MVP backed by Supabase.

## Current MVP
- Email/password sign-up and sign-in.
- Profiles (username, display name, bio).
- Photo publishing to a private Supabase Storage bucket using signed upload URLs.
- Server-verified media registration through `media-finalize`.
- Feed from the `post_feed` view.
- Likes and bookmarks.
- Public posts and locked-post metadata/boost progress.

## Backend
Supabase project: `uqtrujlkxkvercdcdwml`

The browser only contains the Supabase publishable key. Never put a Supabase secret/service-role key in this repository.

## Run
Open `index.html` through a local web server (for example VS Code Live Server). ES modules may not work from a `file://` URL.

## GitHub Pages
Repository Settings → Pages → Deploy from a branch → `main` → `/ (root)`.

Then add the deployed site URL to Supabase Authentication → URL Configuration → Site URL and Redirect URLs.

## Important limitations
- Boost payments are not connected. The UI does not accept or confirm paid boosts.
- Locked posts show a locked state; there is not yet a blurred preview pipeline or boost checkout.
- External storage accounts, multi-project pooling, and migration tooling are not operational yet.
- Comments are represented in feed counts but the comment composer is not in this first frontend pass.
- Test authentication, upload, publishing, and access rules before inviting users.
