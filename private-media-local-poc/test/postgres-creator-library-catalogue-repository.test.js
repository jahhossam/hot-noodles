import test from "node:test";
import assert from "node:assert/strict";
import { PostgresCreatorLibraryCatalogueRepository } from "../src/postgres-creator-library-catalogue-repository.js";

const creator = "11111111-1111-4111-8111-111111111111";
const viewer = "22222222-2222-4222-8222-222222222222";
const asset = "33333333-3333-4333-8333-333333333333";
const createdAt = "2026-12-31T05:00:00.000Z";

function poolFor(rows = []) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      return { rows: sql.includes("SELECT id, creator_id, title") ? rows : [], rowCount: rows.length };
    },
    release() {},
  };
  return { calls, async connect() { return client; } };
}

test("member catalogue query only returns published and approved assets", async () => {
  const pool = poolFor([{
    id: asset, creator_id: creator, title: "Published video", description: "Description",
    duration_seconds: "42.5", poster_media_id: null, lifecycle: "published",
    moderation_status: "approved", downloads_enabled: false, created_at: new Date(createdAt),
    published_at: new Date(createdAt),
  }]);
  const repo = new PostgresCreatorLibraryCatalogueRepository({ pool });
  const page = await repo.listCatalogue({ creatorId: creator, viewerId: viewer, creatorView: false, limit: 10 });
  assert.equal(page.assets.length, 1);
  assert.equal(page.assets[0].durationSeconds, 42.5);
  const query = pool.calls.find(call => call.sql.includes("SELECT id, creator_id, title"));
  assert.match(query.sql, /lifecycle = 'published' AND moderation_status = 'approved'/);
  assert.equal(query.values[1], false);
  assert.equal(query.values[4], 11);
  assert.ok(pool.calls.some(call => call.sql.includes('SET LOCAL ROLE "private_media_gateway"')));
});

test("creator catalogue view is owner-bound and can include non-removed drafts", async () => {
  const pool = poolFor([]);
  const repo = new PostgresCreatorLibraryCatalogueRepository({ pool });
  await repo.listCatalogue({ creatorId: creator, viewerId: creator, creatorView: true });
  const query = pool.calls.find(call => call.sql.includes("SELECT id, creator_id, title"));
  assert.match(query.sql, /lifecycle <> 'removed'/);
  assert.equal(query.values[1], true);
  await assert.rejects(
    repo.listCatalogue({ creatorId: creator, viewerId: viewer, creatorView: true }),
    /creator identity/,
  );
  assert.equal(pool.calls.filter(call => call.sql.includes("SELECT id, creator_id, title")).length, 1);
});

test("catalogue query validates pagination and cursor pairs before SQL", async () => {
  const pool = poolFor();
  const repo = new PostgresCreatorLibraryCatalogueRepository({ pool });
  await assert.rejects(repo.listCatalogue({ creatorId: creator, viewerId: viewer, limit: 51 }), /invalid/);
  await assert.rejects(repo.listCatalogue({
    creatorId: creator, viewerId: viewer, beforeCreatedAt: createdAt,
  }), /invalid/);
  assert.equal(pool.calls.length, 0);
});
