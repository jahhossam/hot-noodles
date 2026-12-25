-- Durable Creator Library user reports and moderator review history.
-- Reported asset IDs remain opaque until the canonical video catalogue is mapped.

CREATE TABLE IF NOT EXISTS private_media.creator_library_reports (
  id uuid PRIMARY KEY,
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  asset_id text NOT NULL CHECK (length(btrim(asset_id)) BETWEEN 1 AND 200),
  category text NOT NULL CHECK (category IN (
    'copyright_or_rights', 'privacy_or_consent', 'harmful_or_illegal_content',
    'impersonation_or_fraud', 'other'
  )),
  explanation text NOT NULL CHECK (length(btrim(explanation)) BETWEEN 20 AND 2000),
  evidence_references text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (cardinality(evidence_references) <= 5),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'triaged', 'actioned', 'dismissed')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  resolution_action text CHECK (resolution_action IS NULL OR resolution_action IN (
    'no_content_change', 'content_removed', 'referred_for_follow_up'
  )),
  internal_review_note text CHECK (internal_review_note IS NULL OR length(internal_review_note) <= 2000),
  reporter_message text CHECK (reporter_message IS NULL OR length(reporter_message) <= 500),
  CHECK (
    (status IN ('submitted', 'triaged') AND resolution_action IS NULL)
    OR (status IN ('actioned', 'dismissed'))
  ),
  CHECK (
    (status = 'submitted' AND reviewed_at IS NULL AND reviewed_by IS NULL)
    OR (status <> 'submitted' AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL)
  ),
  CHECK (status <> 'actioned' OR resolution_action IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS creator_library_reports_one_open_per_reporter_asset_idx
  ON private_media.creator_library_reports (reporter_id, asset_id)
  WHERE status IN ('submitted', 'triaged');
CREATE INDEX IF NOT EXISTS creator_library_reports_queue_idx
  ON private_media.creator_library_reports (status, submitted_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS creator_library_reports_creator_idx
  ON private_media.creator_library_reports (creator_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS private_media.creator_library_report_review_history (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES private_media.creator_library_reports(id) ON DELETE CASCADE,
  from_status text CHECK (from_status IS NULL OR from_status IN ('submitted', 'triaged')),
  to_status text NOT NULL CHECK (to_status IN ('triaged', 'actioned', 'dismissed')),
  moderator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  resolution_action text CHECK (resolution_action IS NULL OR resolution_action IN (
    'no_content_change', 'content_removed', 'referred_for_follow_up'
  )),
  internal_review_note text CHECK (internal_review_note IS NULL OR length(internal_review_note) <= 2000),
  reporter_message text CHECK (reporter_message IS NULL OR length(reporter_message) <= 500),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_status IS DISTINCT FROM to_status),
  CHECK (to_status <> 'actioned' OR resolution_action IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS creator_library_report_review_history_report_cursor_idx
  ON private_media.creator_library_report_review_history (report_id, sequence DESC);

ALTER TABLE private_media.creator_library_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_report_review_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_media.creator_library_report_review_history FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS creator_library_reports_gateway_select ON private_media.creator_library_reports;
DROP POLICY IF EXISTS creator_library_reports_gateway_insert ON private_media.creator_library_reports;
DROP POLICY IF EXISTS creator_library_reports_gateway_update ON private_media.creator_library_reports;
DROP POLICY IF EXISTS creator_library_report_history_gateway_select ON private_media.creator_library_report_review_history;
DROP POLICY IF EXISTS creator_library_report_history_gateway_insert ON private_media.creator_library_report_review_history;

CREATE POLICY creator_library_reports_gateway_select
  ON private_media.creator_library_reports FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_reports_gateway_insert
  ON private_media.creator_library_reports FOR INSERT TO private_media_gateway WITH CHECK (true);
CREATE POLICY creator_library_reports_gateway_update
  ON private_media.creator_library_reports FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
CREATE POLICY creator_library_report_history_gateway_select
  ON private_media.creator_library_report_review_history FOR SELECT TO private_media_gateway USING (true);
CREATE POLICY creator_library_report_history_gateway_insert
  ON private_media.creator_library_report_review_history FOR INSERT TO private_media_gateway WITH CHECK (true);

REVOKE ALL ON TABLE
  private_media.creator_library_reports,
  private_media.creator_library_report_review_history
FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;

GRANT SELECT, INSERT, UPDATE ON TABLE private_media.creator_library_reports TO private_media_gateway;
GRANT SELECT, INSERT ON TABLE private_media.creator_library_report_review_history TO private_media_gateway;
GRANT USAGE, SELECT ON SEQUENCE private_media.creator_library_report_review_history_sequence_seq TO private_media_gateway;

COMMENT ON TABLE private_media.creator_library_reports IS
  'Private user-submitted Creator Library reports; reporter and moderator visibility is enforced by the gateway.';
COMMENT ON TABLE private_media.creator_library_report_review_history IS
  'Append-only moderator status transition history; gateway has no UPDATE or DELETE privilege.';
