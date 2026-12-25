-- Moderator provisioning is an operator-only database workflow.
-- Application roles cannot read, write, or execute these controls.
CREATE TABLE private_media.view_once_moderator_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  moderator_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('activated', 'deactivated')),
  actor_database_role text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

ALTER TABLE private_media.view_once_moderator_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.view_once_moderator_audit FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private_media.view_once_moderator_audit
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;

CREATE FUNCTION private_media.audit_view_once_moderator_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  v_reason text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_reason := nullif(current_setting('private_media.moderator_change_reason', true), '');
    INSERT INTO private_media.view_once_moderator_audit
      (moderator_id, action, actor_database_role, reason)
    VALUES (NEW.user_id, 'activated', session_user,
      coalesce(v_reason, 'Direct database-owner provisioning'));
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.active IS DISTINCT FROM NEW.active THEN
    v_reason := nullif(current_setting('private_media.moderator_change_reason', true), '');
    INSERT INTO private_media.view_once_moderator_audit
      (moderator_id, action, actor_database_role, reason)
    VALUES (NEW.user_id, CASE WHEN NEW.active THEN 'activated' ELSE 'deactivated' END,
      session_user, coalesce(v_reason, 'Direct database-owner status change'));
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO private_media.view_once_moderator_audit
      (moderator_id, action, actor_database_role, reason)
    VALUES (OLD.user_id, 'deactivated', session_user,
      'Auth account deleted; moderator access removed');
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private_media.audit_view_once_moderator_change()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;

CREATE TRIGGER view_once_moderator_audit_after_insert
  AFTER INSERT ON private_media.view_once_moderators
  FOR EACH ROW EXECUTE FUNCTION private_media.audit_view_once_moderator_change();
CREATE TRIGGER view_once_moderator_audit_after_update
  AFTER UPDATE OF active ON private_media.view_once_moderators
  FOR EACH ROW EXECUTE FUNCTION private_media.audit_view_once_moderator_change();
CREATE TRIGGER view_once_moderator_audit_after_delete
  AFTER DELETE ON private_media.view_once_moderators
  FOR EACH ROW EXECUTE FUNCTION private_media.audit_view_once_moderator_change();

CREATE FUNCTION private_media.activate_view_once_moderator(p_user_id uuid, p_reason text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media, auth
AS $function$
DECLARE
  v_rows bigint := 0;
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Moderator provisioning is restricted to database operators'
      USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'A valid user ID and a 5-500 character reason are required'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'The selected Auth user does not exist' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('private_media.moderator_change_reason', btrim(p_reason), true);
  INSERT INTO private_media.view_once_moderators(user_id, active)
  VALUES (p_user_id, true)
  ON CONFLICT (user_id) DO UPDATE SET active = true
  WHERE private_media.view_once_moderators.active = false;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END
$function$;

CREATE FUNCTION private_media.deactivate_view_once_moderator(p_user_id uuid, p_reason text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private_media
AS $function$
DECLARE
  v_changed boolean := false;
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Moderator provisioning is restricted to database operators'
      USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'A valid user ID and a 5-500 character reason are required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('private_media.moderator_change_reason', btrim(p_reason), true);
  UPDATE private_media.view_once_moderators
     SET active = false
   WHERE user_id = p_user_id AND active = true;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END
$function$;

REVOKE ALL ON FUNCTION private_media.activate_view_once_moderator(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;
REVOKE ALL ON FUNCTION private_media.deactivate_view_once_moderator(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;


CREATE FUNCTION private_media.prevent_view_once_moderator_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  -- Permit only an Auth-user FK cascade; direct moderator deletion is forbidden.
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Moderators must be deactivated, not deleted'
    USING ERRCODE = '23514';
END
$function$;

CREATE TRIGGER view_once_moderator_no_delete
  BEFORE DELETE ON private_media.view_once_moderators
  FOR EACH ROW EXECUTE FUNCTION private_media.prevent_view_once_moderator_delete();

CREATE FUNCTION private_media.prevent_view_once_moderator_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION 'Moderator audit records are append-only'
    USING ERRCODE = '23514';
END
$function$;

CREATE TRIGGER view_once_moderator_audit_append_only
  BEFORE UPDATE OR DELETE ON private_media.view_once_moderator_audit
  FOR EACH ROW EXECUTE FUNCTION private_media.prevent_view_once_moderator_audit_mutation();

REVOKE ALL ON FUNCTION private_media.prevent_view_once_moderator_delete()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;
REVOKE ALL ON FUNCTION private_media.prevent_view_once_moderator_audit_mutation()
  FROM PUBLIC, anon, authenticated, service_role, private_media_gateway,
       private_media_worker, private_media_validator, private_media_cleanup_worker;

COMMENT ON TABLE private_media.view_once_moderator_audit IS
  'Append-only operator audit trail for moderator activation and deactivation.';
COMMENT ON FUNCTION private_media.activate_view_once_moderator(uuid, text) IS
  'Operator-only moderator activation. Requires an existing auth.users record and a reason.';
COMMENT ON FUNCTION private_media.deactivate_view_once_moderator(uuid, text) IS
  'Operator-only moderator deactivation. Existing moderation decisions remain immutable.';
