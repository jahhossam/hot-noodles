-- Fail-closed publication gate for View Once uploads.
-- A validated rendition is not publishable until its owner has attested to
-- their rights/consent and an independently authorized moderator approves it.

CREATE TABLE private_media.view_once_moderators (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

ALTER TABLE private_media.view_once_moderators ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_moderators FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private_media.view_once_moderators
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_cleanup_worker;

ALTER TABLE private_media.view_once_upload_sessions
  ADD COLUMN rights_attested_at timestamptz,
  ADD COLUMN rights_attested_by uuid REFERENCES auth.users(id),
  ADD COLUMN moderation_status text NOT NULL DEFAULT 'pending_review'
    CHECK (moderation_status IN ('pending_review', 'approved', 'rejected')),
  ADD COLUMN moderation_reviewed_at timestamptz,
  ADD COLUMN moderation_reviewed_by uuid REFERENCES auth.users(id),
  ADD COLUMN moderation_decision_note text
    CHECK (moderation_decision_note IS NULL OR length(moderation_decision_note) <= 1000),
  ADD CONSTRAINT view_once_upload_rights_attestation_pair_check
    CHECK (
      (rights_attested_at IS NULL AND rights_attested_by IS NULL)
      OR (rights_attested_at IS NOT NULL AND rights_attested_by = owner_id)
    ),
  ADD CONSTRAINT view_once_upload_moderation_decision_check
    CHECK (
      (moderation_status = 'pending_review' AND
       moderation_reviewed_at IS NULL AND moderation_reviewed_by IS NULL)
      OR
      (moderation_status IN ('approved', 'rejected') AND
       moderation_reviewed_at IS NOT NULL AND moderation_reviewed_by IS NOT NULL AND
       moderation_reviewed_by <> owner_id)
    );

CREATE INDEX view_once_upload_sessions_moderation_queue_idx
  ON private_media.view_once_upload_sessions (created_at, id)
  WHERE state = 'validated' AND moderation_status = 'pending_review';

CREATE FUNCTION private_media.enforce_view_once_upload_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'view_once_upload_sessions' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.state <> 'created' OR
         NEW.rights_attested_at IS NOT NULL OR NEW.rights_attested_by IS NOT NULL OR
         NEW.moderation_status <> 'pending_review' OR
         NEW.moderation_reviewed_at IS NOT NULL OR NEW.moderation_reviewed_by IS NOT NULL THEN
        RAISE EXCEPTION 'New View Once sessions must begin without rights attestation or moderator approval'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

    IF NEW.rights_attested_by IS DISTINCT FROM OLD.rights_attested_by THEN
      IF OLD.rights_attested_by IS NOT NULL OR
         NEW.rights_attested_by IS DISTINCT FROM NEW.owner_id OR
         NEW.rights_attested_at IS NOT NULL THEN
        RAISE EXCEPTION 'View Once rights attestation must be a one-time owner action'
          USING ERRCODE = '23514';
      END IF;
      NEW.rights_attested_at := statement_timestamp();
    ELSIF NEW.rights_attested_at IS DISTINCT FROM OLD.rights_attested_at THEN
      RAISE EXCEPTION 'View Once rights attestation timestamp is database-controlled'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status THEN
      IF OLD.moderation_status <> 'pending_review' OR
         NEW.state <> 'validated' OR
         NEW.moderation_status NOT IN ('approved', 'rejected') OR
         NEW.moderation_reviewed_by IS NULL OR
         NEW.moderation_reviewed_by = NEW.owner_id OR
         NEW.moderation_reviewed_at IS NOT NULL OR
         NOT EXISTS (
           SELECT 1 FROM private_media.view_once_moderators m
           WHERE m.user_id = NEW.moderation_reviewed_by AND m.active
         ) THEN
        RAISE EXCEPTION 'View Once moderation decision is not authorized'
          USING ERRCODE = '23514';
      END IF;
      NEW.moderation_reviewed_at := statement_timestamp();
    ELSIF NEW.moderation_reviewed_by IS DISTINCT FROM OLD.moderation_reviewed_by OR
          NEW.moderation_reviewed_at IS DISTINCT FROM OLD.moderation_reviewed_at OR
          NEW.moderation_decision_note IS DISTINCT FROM OLD.moderation_decision_note THEN
      RAISE EXCEPTION 'View Once moderation audit fields are database-controlled'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.state = 'published' AND OLD.state IS DISTINCT FROM 'published' THEN
      IF NEW.rights_attested_at IS NULL OR
         NEW.rights_attested_by IS DISTINCT FROM NEW.owner_id OR
         NEW.moderation_status <> 'approved' OR
         NOT EXISTS (
           SELECT 1 FROM private_media.view_once_moderators m
           WHERE m.user_id = NEW.moderation_reviewed_by AND m.active
         ) OR
         NOT EXISTS (
           SELECT 1 FROM private_media.view_once_clips c
           WHERE c.clip_id = NEW.asset_id AND c.owner_id = NEW.owner_id
             AND c.status_id = NEW.status_id AND c.state = 'published'
         ) THEN
        RAISE EXCEPTION 'View Once publication requires owner rights attestation and active moderator approval'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'view_once_clips' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.clip_id IS DISTINCT FROM OLD.clip_id OR
         NEW.status_id IS DISTINCT FROM OLD.status_id OR
         NEW.owner_id IS DISTINCT FROM OLD.owner_id OR
         NEW.object_key IS DISTINCT FROM OLD.object_key OR
         NEW.cover_object_key IS DISTINCT FROM OLD.cover_object_key OR
         NEW.duration_ms IS DISTINCT FROM OLD.duration_ms OR
         NEW.byte_size IS DISTINCT FROM OLD.byte_size OR
         NEW.sha256 IS DISTINCT FROM OLD.sha256 OR
         NEW.content_type IS DISTINCT FROM OLD.content_type OR
         NEW.published_at IS DISTINCT FROM OLD.published_at OR
         NEW.expires_at IS DISTINCT FROM OLD.expires_at OR
         (NEW.removed_at IS DISTINCT FROM OLD.removed_at AND
          NOT (OLD.state = 'published' AND NEW.state = 'removed')) OR
         (NEW.state IS DISTINCT FROM OLD.state AND
          NOT (OLD.state = 'published' AND NEW.state = 'removed')) OR
         (OLD.state = 'published' AND NEW.state = 'removed' AND NEW.removed_at IS NULL) THEN
        RAISE EXCEPTION 'Published View Once clip metadata is immutable'
          USING ERRCODE = '23514';
      END IF;
    ELSIF TG_OP = 'INSERT' THEN
      IF NOT EXISTS (
      SELECT 1
      FROM private_media.view_once_upload_sessions s
      JOIN private_media.view_once_moderators m
        ON m.user_id = s.moderation_reviewed_by AND m.active
      WHERE s.asset_id = NEW.clip_id
        AND s.owner_id = NEW.owner_id
        AND s.status_id = NEW.status_id
        AND s.state = 'validated'
        AND s.rights_attested_at IS NOT NULL
        AND s.rights_attested_by = s.owner_id
        AND s.moderation_status = 'approved'
        AND s.moderation_reviewed_at IS NOT NULL
        AND s.processed_object_key = NEW.object_key
        AND s.poster_object_key IS NOT DISTINCT FROM NEW.cover_object_key
        AND s.processed_duration_ms = NEW.duration_ms
        AND s.processed_size = NEW.byte_size
        AND s.processed_sha256 = NEW.sha256
        AND NEW.content_type = 'video/mp4'
    ) THEN
        RAISE EXCEPTION 'View Once clip insert requires a validated session, owner rights attestation and active moderator approval'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.enforce_view_once_upload_approval() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER view_once_upload_approval_insert_guard
  BEFORE INSERT ON private_media.view_once_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.enforce_view_once_upload_approval();

CREATE TRIGGER view_once_upload_approval_guard
  BEFORE UPDATE OF state, rights_attested_at, rights_attested_by,
                   moderation_status, moderation_reviewed_at, moderation_reviewed_by,
                   moderation_decision_note
  ON private_media.view_once_upload_sessions
  FOR EACH ROW EXECUTE FUNCTION private_media.enforce_view_once_upload_approval();

CREATE TRIGGER view_once_clip_approval_guard
  BEFORE INSERT OR UPDATE ON private_media.view_once_clips
  FOR EACH ROW EXECUTE FUNCTION private_media.enforce_view_once_upload_approval();
CREATE FUNCTION private_media.verify_view_once_clip_publication()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM private_media.view_once_upload_sessions s
    JOIN private_media.view_once_moderators m
      ON m.user_id = s.moderation_reviewed_by AND m.active
    WHERE s.asset_id = NEW.clip_id
      AND s.owner_id = NEW.owner_id
      AND s.status_id = NEW.status_id
      AND s.state = 'published'
      AND s.published_clip_id = NEW.clip_id
      AND s.rights_attested_at IS NOT NULL
      AND s.rights_attested_by = s.owner_id
      AND s.moderation_status = 'approved'
      AND s.moderation_reviewed_at IS NOT NULL
      AND s.processed_object_key = NEW.object_key
      AND s.poster_object_key IS NOT DISTINCT FROM NEW.cover_object_key
      AND s.processed_duration_ms = NEW.duration_ms
      AND s.processed_size = NEW.byte_size
      AND s.processed_sha256 = NEW.sha256
      AND NEW.content_type = 'video/mp4'
      AND EXISTS (
        SELECT 1 FROM private_media.view_once_clips c
        WHERE c.clip_id = NEW.clip_id AND c.state = 'published'
          AND c.object_key = NEW.object_key
      )
  ) THEN
    RAISE EXCEPTION 'Published View Once clip must commit with its approved upload session'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION private_media.verify_view_once_clip_publication()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_cleanup_worker;

CREATE CONSTRAINT TRIGGER view_once_clip_session_commit_guard
  AFTER INSERT ON private_media.view_once_clips
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private_media.verify_view_once_clip_publication();

