# Hot-noodles 🍜

A mobile-first photo-sharing MVP backed by Supabase.

## Current MVP
- One-tap anonymous guest sessions for testing (no email or password).
- Profiles (username, display name, bio).
- Photo publishing to a private Supabase Storage bucket using signed upload URLs.
- Server-verified media registration through `media-finalize`.
- Feed from the `post_feed` view.
- Likes and bookmarks.
- Public posts and locked-post metadata/boost progress.

## Backend
Supabase project: `uqtrujlkxkvercdcdwml`

The browser only contains the Supabase publishable key. Never put a Supabase secret/service-role key in this repository.

## Enable guest testing

In Supabase Dashboard, open **Authentication → Providers** and enable **Anonymous Sign-Ins**. The frontend uses Supabase anonymous auth so guest sessions still receive authenticated user IDs and remain compatible with the app's RLS policies.

Guest accounts are not recoverable after sign-out or clearing browser data. Repeated guest creation is subject to Supabase's anonymous sign-in rate limit (currently 30 requests per hour per IP by default). This avoids email delivery/confirmation limits, but is not unlimited.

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
