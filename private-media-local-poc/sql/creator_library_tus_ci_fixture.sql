-- Test-only baseline tables needed by the Creator Library pipeline migration.
-- The disposable local Supabase TUS workflow copies this file into its temporary
-- migration directory before applying the product migrations. Never apply this
-- fixture to a hosted project.
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE public.media_objects (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_provider text NOT NULL DEFAULT 'supabase',
  storage_connection_id uuid,
  bucket_name text NOT NULL,
  object_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  status text NOT NULL DEFAULT 'ready'
    CHECK (status IN ('uploading', 'ready', 'moving', 'missing', 'deleted'))
);
