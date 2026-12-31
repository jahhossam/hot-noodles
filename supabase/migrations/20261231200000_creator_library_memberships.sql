-- Durable Creator Library membership state.
-- Membership issuance/payment is intentionally separate: this table is the
-- authorization source once an existing, verified membership is provisioned.
-- No payment provider or client is allowed to write these records directly.

CREATE TABLE IF NOT EXISTS private_media.creator_library_memberships (
  id uuid PRIMARY KEY,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('active', 'suspended', 'cancelled', 'expired')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  suspended_at timestamptz,
  suspended_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  suspension_reason text CHECK (
    suspension_reason IS NULL OR length(btrim(suspension_reason)) BETWEEN 1 AND 240
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (creator_id <> member_id),
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK (
    (state = 'suspended' AND suspended_at IS NOT NULL AND suspended_by = creator_id)
    OR (state <> 'suspended' AND suspended_at IS NULL AND suspended_by IS NULL
        AND suspension_reason IS NULL)
  ),
  UNIQUE (creator_id, member_id)
);

CREATE INDEX IF NOT EXISTS creator_library_memberships_member_state_idx
  ON private_media.creator_library_memberships (member_id, state, ends_at);
CREATE INDEX IF NOT EXISTS creator_library_memberships_creator_state_idx
  ON private_media.creator_library_memberships (creator_id, state, created_at DESC);

CREATE OR REPLACE FUNCTION private_media.guard_creator_library_membership()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, private_media
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.member_id IS DISTINCT FROM OLD.member_id
       OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Creator Library membership identity is immutable'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
         (OLD.state = 'active' AND NEW.state IN ('suspended', 'cancelled', 'expired'))
      OR (OLD.state = 'suspended' AND NEW.state IN ('active', 'cancelled', 'expired'))
    ) THEN
      RAISE EXCEPTION 'Invalid Creator Library membership state transition'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.state = 'suspended' THEN
    IF NEW.suspended_at IS NULL OR NEW.suspended_by IS DISTINCT FROM NEW.creator_id THEN
      RAISE EXCEPTION 'Only the creator can suspend a membership'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    NEW.suspended_at := NULL;
    NEW.suspended_by := NULL;
    NEW.suspension_reason := NULL;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.guard_creator_library_membership()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
DROP TRIGGER IF EXISTS creator_library_membership_guard
  ON private_media.creator_library_memberships;
CREATE TRIGGER creator_library_membership_guard
  BEFORE INSERT OR UPDATE ON private_media.creator_library_memberships
  FOR EACH ROW EXECUTE FUNCTION private_media.guard_creator_library_membership();

ALTER TABLE private_media.creator_library_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_memberships FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS creator_library_memberships_gateway_select
  ON private_media.creator_library_memberships;
DROP POLICY IF EXISTS creator_library_memberships_gateway_insert
  ON private_media.creator_library_memberships;
DROP POLICY IF EXISTS creator_library_memberships_gateway_update
  ON private_media.creator_library_memberships;

CREATE POLICY creator_library_memberships_gateway_select
  ON private_media.creator_library_memberships FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_memberships_gateway_insert
  ON private_media.creator_library_memberships FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_memberships_gateway_update
  ON private_media.creator_library_memberships FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE private_media.creator_library_memberships
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_memberships
  TO private_media_gateway;

COMMENT ON TABLE private_media.creator_library_memberships IS
  'Durable Creator Library membership authorization state. Provisioning must be performed only by a trusted server-side membership workflow; client-side direct writes are denied.';
