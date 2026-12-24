ALTER TABLE private_media.view_once_upload_sessions DROP CONSTRAINT view_once_upload_sessions_state_check;
ALTER TABLE private_media.view_once_upload_sessions ADD CONSTRAINT view_once_upload_sessions_state_check CHECK (state IN ('created','receiving','uploaded','finalizing','finalized','processed','validated','published','rejected','expired','cancelled'));
ALTER TABLE private_media.view_once_upload_sessions
 ADD COLUMN processed_object_key text UNIQUE CHECK(processed_object_key IS NULL OR (processed_object_key LIKE 'private/view-once-processed/%' AND left(processed_object_key,1)<>'/' AND processed_object_key !~ '(^|/)\.\.?(/|$)')),
 ADD COLUMN poster_object_key text UNIQUE CHECK(poster_object_key IS NULL OR (poster_object_key LIKE 'private/view-once-posters/%' AND left(poster_object_key,1)<>'/' AND poster_object_key !~ '(^|/)\.\.?(/|$)')),
 ADD COLUMN processed_size bigint CHECK(processed_size IS NULL OR processed_size BETWEEN 1 AND 52428800),
 ADD COLUMN processed_sha256 text CHECK(processed_sha256 IS NULL OR processed_sha256 ~ '^[a-f0-9]{64}$'),
 ADD COLUMN poster_size bigint CHECK(poster_size IS NULL OR poster_size BETWEEN 1 AND 2097152),
 ADD COLUMN poster_sha256 text CHECK(poster_sha256 IS NULL OR poster_sha256 ~ '^[a-f0-9]{64}$'),
 ADD COLUMN processed_duration_ms integer CHECK(processed_duration_ms IS NULL OR processed_duration_ms BETWEEN 1 AND 10000);
ALTER TABLE private_media.view_once_upload_sessions ADD CONSTRAINT view_once_upload_sessions_processed_metadata_check CHECK(state NOT IN ('processed','validated','published') OR (processed_object_key IS NOT NULL AND poster_object_key IS NOT NULL AND processed_size IS NOT NULL AND processed_sha256 IS NOT NULL AND poster_size IS NOT NULL AND poster_sha256 IS NOT NULL AND processed_duration_ms IS NOT NULL));
CREATE POLICY view_once_upload_sessions_worker_select ON private_media.view_once_upload_sessions FOR SELECT TO private_media_worker USING(state='finalized' AND EXISTS(SELECT 1 FROM private_media.view_once_processing_jobs j WHERE j.upload_session_id=view_once_upload_sessions.id AND j.state='processing'));
CREATE POLICY view_once_upload_sessions_worker_update ON private_media.view_once_upload_sessions FOR UPDATE TO private_media_worker USING(state='finalized' AND EXISTS(SELECT 1 FROM private_media.view_once_processing_jobs j WHERE j.upload_session_id=view_once_upload_sessions.id AND j.state='processing')) WITH CHECK(state='processed' AND EXISTS(SELECT 1 FROM private_media.view_once_processing_jobs j WHERE j.upload_session_id=view_once_upload_sessions.id AND j.state='processing'));
REVOKE ALL ON TABLE private_media.view_once_upload_sessions FROM private_media_worker;
GRANT SELECT(id,asset_id,owner_id,state,expected_size,expected_sha256,uploaded_size,actual_sha256,final_object_key,expires_at) ON TABLE private_media.view_once_upload_sessions TO private_media_worker;
GRANT UPDATE(state,processed_object_key,poster_object_key,processed_size,processed_sha256,poster_size,poster_sha256,processed_duration_ms,updated_at) ON TABLE private_media.view_once_upload_sessions TO private_media_worker;
