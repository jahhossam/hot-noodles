import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../../supabase/migrations/20261225150000_view_once_moderator_review_functions.sql", import.meta.url), "utf8");

test("moderation queue is limited to active reviewers and eligible non-owner uploads", () => {
  assert.match(sql, /FUNCTION private_media\.list_view_once_moderation_queue[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = pg_catalog, private_media/i);
  assert.match(sql, /m\.user_id = p_moderator_id AND m\.active/i);
  assert.match(sql, /s\.state = 'validated'[\s\S]*?s\.moderation_status = 'pending_review'[\s\S]*?s\.owner_id <> p_moderator_id/i);
  assert.match(sql, /s\.rights_attested_by = s\.owner_id/i);
  assert.match(sql, /s\.processed_object_key IS NOT NULL[\s\S]*?s\.poster_object_key IS NOT NULL/i);
  const queueSignature = sql.slice(sql.indexOf("RETURNS TABLE"), sql.indexOf("LANGUAGE plpgsql"));
  assert.doesNotMatch(queueSignature, /object_key|sha256/i);
});

test("moderation preview lookup returns only the exact processed media for a pending eligible session", () => {
  assert.match(sql, /FUNCTION private_media\.get_view_once_moderation_media[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = pg_catalog, private_media/i);
  assert.match(sql, /s\.id = p_session_id[\s\S]*?s\.state = 'validated'[\s\S]*?s\.moderation_status = 'pending_review'[\s\S]*?s\.owner_id <> p_moderator_id/i);
  assert.match(sql, /s\.processed_object_key, s\.poster_object_key/i);
  assert.match(sql, /s\.rights_attested_by = s\.owner_id/i);
});

test("moderator decision requires a recent completed preview recorded in a private audit table", () => {
  assert.match(sql, /CREATE TABLE private_media\.view_once_moderation_previews[\s\S]*?ENABLE ROW LEVEL SECURITY[\s\S]*?FORCE ROW LEVEL SECURITY/i);
  assert.match(sql, /CREATE FUNCTION private_media\.record_view_once_moderation_preview[\s\S]*?m\.user_id = p_moderator_id AND m\.active/i);
  assert.match(sql, /s\.moderation_status = 'pending_review'[\s\S]*?s\.owner_id <> p_moderator_id/i);
  assert.match(sql, /ON CONFLICT \(moderator_id, session_id\)[\s\S]*?previewed_at = EXCLUDED\.previewed_at/i);
  assert.match(sql, /p\.previewed_at > statement_timestamp\(\) - interval '30 minutes'/i);
});

test("moderator decisions are active-reviewer-only, one-shot, owner-independent and lease-free", () => {
  assert.match(sql, /FUNCTION private_media\.decide_view_once_moderation[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = pg_catalog, private_media/i);
  assert.match(sql, /p_decision NOT IN \('approved', 'rejected'\)/i);
  assert.match(sql, /FOR UPDATE/i);
  assert.match(sql, /target\.state <> 'validated'/i);
  assert.match(sql, /target\.moderation_status <> 'pending_review'/i);
  assert.match(sql, /target\.owner_id = p_moderator_id/i);
  assert.match(sql, /moderation_reviewed_by = p_moderator_id/i);
  assert.match(sql, /moderation_decision_note = normalized_note/i);
  assert.match(sql, /RETURNING s\.id, s\.moderation_status, s\.moderation_reviewed_at/i);
});

test("only the trusted private-media gateway can execute moderator review functions", () => {
  for (const signature of [
    "private_media.list_view_once_moderation_queue(uuid, integer)",
    "private_media.get_view_once_moderation_media(uuid, uuid)",
    "private_media.record_view_once_moderation_preview(uuid, uuid)",
    "private_media.decide_view_once_moderation(uuid, uuid, text, text)",
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION ${signature}`));
    assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION ${signature}`));
  }
  assert.match(sql, /FROM PUBLIC, anon, authenticated, service_role, private_media_worker,[\s\S]*?private_media_cleanup_worker/i);
  assert.match(sql, /TO private_media_gateway/i);
});
