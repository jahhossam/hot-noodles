import test from "node:test";
import assert from "node:assert/strict";
import { PostgresViewOnceRepository } from "../src/postgres-view-once-repository.js";

function repositoryWithRows(rowsByFunction) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql: String(sql), values });
      const name = String(sql).match(/private_media\.(list_view_once_moderation_queue|get_view_once_moderation_media|record_view_once_moderation_preview|decide_view_once_moderation)/)?.[1];
      return { rows: name ? (rowsByFunction[name] || []) : [] };
    },
    release() {},
  };
  return {
    calls,
    repository: new PostgresViewOnceRepository({
      pool: { async connect() { return client; } },
    }),
  };
}

test("moderator queue uses the narrowly granted database function and returns no object keys", async () => {
  const { repository, calls } = repositoryWithRows({
    list_view_once_moderation_queue: [{
      session_id: "11111111-1111-4111-8111-111111111111",
      asset_id: "22222222-2222-4222-8222-222222222222",
      owner_id: "33333333-3333-4333-8333-333333333333",
      submitted_at: "2026-12-25T12:00:00.000Z",
      duration_ms: 7000,
      processed_size: "12345",
      poster_size: "678",
    }],
  });
  const items = await repository.listModerationQueue({
    moderatorId: "44444444-4444-4444-8444-444444444444", limit: 20,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].durationMs, 7000);
  assert.equal(items[0].processedSize, 12345);
  assert.equal("objectKey" in items[0], false);
  assert.match(calls.find(x => x.sql.includes("list_view_once_moderation_queue")).sql, /SELECT \* FROM private_media\.list_view_once_moderation_queue/);
  assert.deepEqual(calls.find(x => x.sql.includes("list_view_once_moderation_queue")).values,
    ["44444444-4444-4444-8444-444444444444", 20]);
  assert.ok(calls.some(x => x.sql === "SET LOCAL ROLE \"private_media_gateway\""));
});

test("moderator preview lookup returns only server-side scoped media metadata", async () => {
  const { repository, calls } = repositoryWithRows({
    get_view_once_moderation_media: [{
      session_id: "11111111-1111-4111-8111-111111111111",
      asset_id: "22222222-2222-4222-8222-222222222222",
      rendition_object_key: "private/view-once-processed/22222222-2222-4222-8222-222222222222.mp4",
      poster_object_key: "private/view-once-posters/22222222-2222-4222-8222-222222222222.jpg",
      content_type: "video/mp4", duration_ms: 7000, byte_size: "12345", sha256: "ab".repeat(32),
    }],
  });
  const media = await repository.getModerationMedia({
    moderatorId: "44444444-4444-4444-8444-444444444444",
    sessionId: "11111111-1111-4111-8111-111111111111",
  });
  assert.match(media.objectKey, /^private\/view-once-processed\//);
  assert.equal(media.byteSize, 12345);
  assert.ok(calls.some(x => x.sql.includes("get_view_once_moderation_media")));
});

test("completed moderator preview is recorded through its restricted database function", async () => {
  const { repository, calls } = repositoryWithRows({
    record_view_once_moderation_preview: [{ previewed_at: "2026-12-25T12:20:00.000Z" }],
  });
  const result = await repository.recordModerationPreview({
    moderatorId: "44444444-4444-4444-8444-444444444444",
    sessionId: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(result, "2026-12-25T12:20:00.000Z");
  const call = calls.find(x => x.sql.includes("record_view_once_moderation_preview"));
  assert.deepEqual(call.values, [
    "44444444-4444-4444-8444-444444444444",
    "11111111-1111-4111-8111-111111111111",
  ]);
});

test("moderator decision is parameterized and maps database-controlled audit fields", async () => {
  const { repository, calls } = repositoryWithRows({
    decide_view_once_moderation: [{
      session_id: "11111111-1111-4111-8111-111111111111",
      moderation_status: "approved",
      reviewed_at: "2026-12-25T12:30:00.000Z",
      reviewed_by: "44444444-4444-4444-8444-444444444444",
      decision_note: "Reviewed",
    }],
  });
  const result = await repository.decideModeration({
    moderatorId: "44444444-4444-4444-8444-444444444444",
    sessionId: "11111111-1111-4111-8111-111111111111",
    decision: "approved",
    note: "Reviewed",
  });
  assert.equal(result.moderationStatus, "approved");
  assert.equal(result.reviewedBy, "44444444-4444-4444-8444-444444444444");
  const call = calls.find(x => x.sql.includes("decide_view_once_moderation"));
  assert.deepEqual(call.values, [
    "44444444-4444-4444-8444-444444444444",
    "11111111-1111-4111-8111-111111111111",
    "approved",
    "Reviewed",
  ]);
});
