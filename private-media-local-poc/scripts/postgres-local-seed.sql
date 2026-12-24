-- LOCAL POC ONLY. Synthetic identities and membership records.
-- Re-running this file resets only these three disposable fixture memberships.

INSERT INTO private_media.creator_memberships
  (member_id, creator_id, status, started_at, expires_at, suspended_at, revoked_at, updated_at)
VALUES
  ('member-1', 'owner-1', 'active', '2026-12-20T00:00:00Z', '2027-01-20T00:00:00Z', NULL, NULL, now()),
  ('expired-member-1', 'owner-1', 'active', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', NULL, NULL, now()),
  ('suspended-member-1', 'owner-1', 'suspended', '2026-12-20T00:00:00Z', '2027-01-20T00:00:00Z', '2026-12-22T00:00:00Z', NULL, now())
ON CONFLICT (member_id, creator_id) DO UPDATE SET
  status = EXCLUDED.status,
  started_at = EXCLUDED.started_at,
  expires_at = EXCLUDED.expires_at,
  suspended_at = EXCLUDED.suspended_at,
  revoked_at = EXCLUDED.revoked_at,
  updated_at = EXCLUDED.updated_at;
