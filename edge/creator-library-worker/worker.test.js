import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryWorker } from "./worker.js";
const hyperdrive = { HYPERDRIVE: { connectionString: "postgres://test.invalid/db" } };
const request = path => new Request("https://worker.test" + path);
test("health check does not require a database connection", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {},
  }) });
  const response = await worker.fetch(request("/healthz"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  assert.equal(connected, false);
});
test("readiness rejects missing Hyperdrive", async () => {
  const worker = createCreatorLibraryWorker({ createClient: () => { throw Error("must not run"); } });
  const response = await worker.fetch(request("/readyz"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, "hyperdrive_binding_missing");
});
test("readiness explicitly assumes the NOINHERIT gateway role", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => {},
    query: async sql => { calls.push(sql.trim()); return { rows: [{
      login_role: "creator_library_login", active_role: "private_media_gateway",
      can_login: true, is_superuser: false, bypasses_rls: false,
    }] }; },
    end: async () => {},
  }) });
  const response = await worker.fetch(request("/readyz"), hyperdrive);
  assert.equal(response.status, 200);
  assert.equal(calls[0], "SET ROLE private_media_gateway");
  assert.match(calls[1], /session_user/);
});
test("readiness rejects privileged or unsafe login identities", async t => {
  const rows = [
    { login_role: "postgres", active_role: "private_media_gateway", can_login: true, is_superuser: false, bypasses_rls: true },
    { login_role: "service_role", active_role: "private_media_gateway", can_login: true, is_superuser: false, bypasses_rls: true },
    { login_role: "creator_library_login", active_role: "creator_library_login", can_login: true, is_superuser: false, bypasses_rls: false },
    { login_role: "creator_library_login", active_role: "private_media_gateway", can_login: true, is_superuser: true, bypasses_rls: false },
    { login_role: "creator_library_login", active_role: "private_media_gateway", can_login: true, is_superuser: false, bypasses_rls: true },
  ];
  for (const row of rows) await t.test(row.login_role + "/" + row.active_role, async () => {
    const worker = createCreatorLibraryWorker({ createClient: () => ({
      connect: async () => {}, query: async () => ({ rows: [row] }), end: async () => {},
    }) });
    const response = await worker.fetch(request("/readyz"), hyperdrive);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).reason, "database_role_not_least_privilege");
  });
});
test("role-switch failure fails closed", async () => {
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => {}, query: async () => { throw Error("permission denied"); }, end: async () => {},
  }) });
  assert.equal((await worker.fetch(request("/readyz"), hyperdrive)).status, 503);
});

test("upload creation requires a verified creator identity before database access", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }),
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creators/" + creatorId + "/library/uploads",
    { method: "POST", headers: { Authorization: "Bearer " + "u".repeat(32), "Content-Type": "application/json" },
      body: JSON.stringify({ contentType: "video/mp4", sizeBytes: 1024 }) },
  ), { ...hyperdrive, SUPABASE_URL: "https://uqtrujlkxkvercdcdwml.supabase.co" });
  assert.equal(response.status, 403);
  assert.equal(connected, false);
});

test("upload creation persists a creator-scoped session and returns direct TUS configuration", async () => {
  const calls = [];
  const uploadId = "923e4567-e89b-42d3-a456-426614174000";
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql: sql.trim(), values });
        if (sql.includes("INSERT INTO private_media.creator_library_upload_sessions")) return { rows: [{
          id: values[0], state: "created", expected_content_type: "video/mp4", expected_size_bytes: "1024",
          expires_at: new Date(Date.now() + 1800000), created_at: new Date(), updated_at: new Date(),
        }] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creators/" + creatorId + "/library/uploads",
    { method: "POST", headers: { Authorization: "Bearer " + "v".repeat(32), "Content-Type": "application/json" },
      body: JSON.stringify({ contentType: "video/mp4", sizeBytes: 1024 }) },
  ), { ...hyperdrive, SUPABASE_URL: "https://uqtrujlkxkvercdcdwml.supabase.co" });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.upload.uploadId, /^[0-9a-f-]{36}$/i);
  assert.equal(body.tus.authMode, "supabase-user");
  assert.equal(body.tus.metadata.bucketName, "creator-library-staging");
  assert.equal(body.tus.metadata.objectName, creatorId + "/" + body.upload.uploadId + "/source");
  assert.equal(body.tus.endpoint, "https://uqtrujlkxkvercdcdwml.supabase.co/storage/v1/upload/resumable");
  const insert = calls.find(call => call.sql.includes("INSERT INTO private_media.creator_library_upload_sessions"));
  assert.ok(insert);
  assert.equal(insert.values[0], body.upload.uploadId);
  assert.equal(insert.values[1], creatorId);
  assert.equal(insert.values[2], creatorId + "/" + body.upload.uploadId + "/source");
  assert.equal(insert.values[4], 1024);
  assert.ok(calls.some(call => call.sql === "SET LOCAL ROLE private_media_gateway"));
});

test("upload creation rejects oversized or unsupported metadata before database access", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }),
  });
  for (const payload of [
    { contentType: "image/png", sizeBytes: 1024 },
    { contentType: "video/mp4", sizeBytes: 300 * 1024 * 1024 + 1 },
    { contentType: "video/mp4", sizeBytes: 0 },
    { contentType: "video/mp4", sizeBytes: 1024, extra: true },
  ]) {
    const response = await worker.fetch(new Request(
      "https://worker.test/api/creators/" + creatorId + "/library/uploads",
      { method: "POST", headers: { Authorization: "Bearer " + "w".repeat(32), "Content-Type": "application/json" },
        body: JSON.stringify(payload) },
    ), { ...hyperdrive, SUPABASE_URL: "https://uqtrujlkxkvercdcdwml.supabase.co" });
    assert.equal(response.status, 400);
  }
  assert.equal(connected, false);
});

test("upload status is private to the verified creator", async () => {
  const uploadId = "a23e4567-e89b-42d3-a456-426614174000";
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql: sql.trim(), values });
        if (sql.startsWith("SELECT id, state")) return { rows: [{
          id: uploadId, state: "uploading", expected_content_type: "video/mp4", expected_size_bytes: "1024",
          expires_at: new Date(Date.now() + 60000), created_at: new Date(), updated_at: new Date(),
          uploaded_at: null, processed_at: null, failure_code: null,
        }] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creator-library/uploads/" + uploadId,
    { headers: { Authorization: "Bearer " + "x".repeat(32) } },
  ), hyperdrive);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).upload.state, "uploading");
  const select = calls.find(call => call.sql.startsWith("SELECT id, state"));
  assert.deepEqual(select.values, [uploadId, creatorId]);
});

test("upload cancellation revokes the session and queues exact-object cleanup", async () => {
  const calls = [];
  const uploadId = "a23e4567-e89b-42d3-a456-426614174000";
  const cleanupId = "b23e4567-e89b-42d3-a456-426614174000";
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql: sql.trim(), values });
        if (sql.startsWith("UPDATE private_media.creator_library_upload_sessions")) return { rows: [{
          id: uploadId, creator_id: creatorId, staging_bucket: "creator-library-staging",
          staging_object_key: creatorId + "/" + uploadId + "/source", state: "cancelled",
        }] };
        if (sql.startsWith("SELECT id, state FROM private_media.creator_library_upload_cleanup_jobs")) return { rows: [{ id: cleanupId, state: "queued" }] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creator-library/uploads/" + uploadId,
    { method: "DELETE", headers: { Authorization: "Bearer " + "z".repeat(32) } },
  ), hyperdrive);
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.deepEqual(body, { upload: { uploadId, state: "cancelled" }, cleanup: { jobId: cleanupId, state: "queued" } });
  const update = calls.find(call => call.sql.startsWith("UPDATE private_media.creator_library_upload_sessions"));
  assert.deepEqual(update.values, [uploadId, creatorId]);
  const enqueue = calls.find(call => call.sql.startsWith("INSERT INTO private_media.creator_library_upload_cleanup_jobs"));
  assert.deepEqual(enqueue.values, [uploadId, creatorId, "creator-library-staging", creatorId + "/" + uploadId + "/source"]);
  assert.ok(calls.some(call => call.sql === "SET LOCAL ROLE private_media_gateway"));
});

test("upload cancellation refuses to cancel a processed session", async () => {
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async sql => {
        if (sql.startsWith("SELECT id, creator_id")) return { rows: [{
          id: "a23e4567-e89b-42d3-a456-426614174000", creator_id: creatorId,
          staging_bucket: "creator-library-staging", staging_object_key: creatorId + "/a23e4567-e89b-42d3-a456-426614174000/source", state: "processed",
        }] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creator-library/uploads/a23e4567-e89b-42d3-a456-426614174000",
    { method: "DELETE", headers: { Authorization: "Bearer " + "q".repeat(32) } },
  ), hyperdrive);
  assert.equal(response.status, 409);
});
test("application routes remain closed until implemented", async () => {
  const worker = createCreatorLibraryWorker();
  const response = await worker.fetch(request("/api/creators/example/library/uploads"), {});
  assert.equal(response.status, 501);
  assert.match((await response.json()).error, /not implemented/);
});

const creatorId = "123e4567-e89b-42d3-a456-426614174000";
const memberId = "123e4567-e89b-42d3-a456-426614174001";
const authRequest = (creator, authorization = "Bearer " + "a".repeat(32)) =>
  new Request("https://worker.test/api/creators/" + creator + "/membership", {
    headers: { Authorization: authorization },
  });

test("membership lookup requires a bearer token", async () => {
  const worker = createCreatorLibraryWorker();
  const response = await worker.fetch(authRequest(creatorId, ""), hyperdrive);
  assert.equal(response.status, 401);
});

test("membership lookup rejects invalid Supabase identity", async () => {
  const worker = createCreatorLibraryWorker({ verifyAccessToken: async () => { const e = Error("bad"); e.status = 401; throw e; } });
  const response = await worker.fetch(authRequest(creatorId), hyperdrive);
  assert.equal(response.status, 401);
});

test("creator reads own membership as owner without a database query", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }),
  });
  const response = await worker.fetch(authRequest(creatorId), hyperdrive);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { creator: true, membership: null, active: true });
  assert.equal(connected, false);
});

test("member membership lookup switches to gateway role and queries only the verified actor", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.startsWith("SELECT")) return { rows: [{
          id: "223e4567-e89b-42d3-a456-426614174000",
          state: "active",
          starts_at: new Date(Date.now() - 60000),
          ends_at: null,
        }] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(authRequest(creatorId), hyperdrive);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.creator, false);
  assert.equal(body.active, true);
  assert.equal(calls[0].sql, "SET ROLE private_media_gateway");
  assert.deepEqual(calls[1].values, [creatorId, memberId]);
});

test("membership lookup fails closed when Hyperdrive is missing", async () => {
  const worker = createCreatorLibraryWorker({ verifyAccessToken: async () => memberId });
  const response = await worker.fetch(authRequest(creatorId), {});
  assert.equal(response.status, 503);
});


const catalogueUrl = (creator, query = "") => new Request(
  "https://worker.test/api/creators/" + creator + "/library/catalogue" + query,
  { headers: { Authorization: "Bearer " + "b".repeat(32) } },
);
const assetRow = (id = "323e4567-e89b-42d3-a456-426614174000") => ({
  id, creator_id: creatorId, title: "Test video", description: "Description",
  duration_seconds: 42, poster_media_id: null, lifecycle: "published",
  moderation_status: "approved", downloads_enabled: false,
  created_at: new Date("2026-12-30T10:00:00.000Z"), published_at: new Date("2026-12-30T11:00:00.000Z"),
});

test("catalogue rejects missing authentication", async () => {
  const response = await createCreatorLibraryWorker().fetch(
    new Request("https://worker.test/api/creators/" + creatorId + "/library/catalogue"), hyperdrive,
  );
  assert.equal(response.status, 401);
});

test("catalogue validates limit and cursor before opening database", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }),
  });
  const badLimit = await worker.fetch(catalogueUrl(creatorId, "?limit=51"), hyperdrive);
  assert.equal(badLimit.status, 400);
  const badCursor = await worker.fetch(catalogueUrl(creatorId, "?cursor=not-valid!"), hyperdrive);
  assert.equal(badCursor.status, 400);
  assert.equal(connected, false);
});

test("creator catalogue returns creator assets with bounded pagination", async () => {
  const calls = [];
  const rows = [assetRow(), assetRow("423e4567-e89b-42d3-a456-426614174000")];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        return sql.startsWith("SELECT") ? { rows } : { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(catalogueUrl(creatorId, "?limit=1"), hyperdrive);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.creator, true);
  assert.equal(body.assets.length, 1);
  assert.equal(body.assets[0].title, "Test video");
  assert.equal(body.hasMore, true);
  assert.ok(body.nextCursor);
  assert.deepEqual(calls[1].values, [creatorId, true, null, null, 2]);
  assert.match(calls[1].sql, /lifecycle <> 'removed'/);
});

test("member catalogue requires active membership and exposes approved published assets only", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.includes("creator_library_memberships")) return { rows: [{
          state: "active", starts_at: new Date(Date.now() - 60_000), ends_at: null,
        }] };
        if (sql.includes("creator_library_assets")) return { rows: [assetRow()] };
        return { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(catalogueUrl(creatorId), hyperdrive);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.creator, false);
  assert.equal(body.assets.length, 1);
  const catalogueCall = calls.find(call => call.sql.includes("creator_library_assets"));
  assert.deepEqual(catalogueCall.values, [creatorId, false, null, null, 26]);
  assert.match(catalogueCall.sql, /lifecycle = 'published' AND moderation_status = 'approved'/);
});

test("member catalogue denies missing or expired membership", async () => {
  for (const membership of [
    null,
    { state: "active", starts_at: new Date(Date.now() - 120_000), ends_at: new Date(Date.now() - 60_000) },
  ]) {
    let catalogueQueried = false;
    const worker = createCreatorLibraryWorker({
      verifyAccessToken: async () => memberId,
      createClient: () => ({
        connect: async () => {},
        query: async sql => {
          if (sql.includes("creator_library_memberships")) return { rows: membership ? [membership] : [] };
          if (sql.includes("creator_library_assets")) catalogueQueried = true;
          return { rows: [] };
        },
        end: async () => {},
      }),
    });
    const response = await worker.fetch(catalogueUrl(creatorId), hyperdrive);
    assert.equal(response.status, 403);
    assert.equal(catalogueQueried, false);
  }
});

test("catalogue returns a cursor that can be used for the next page", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => creatorId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        return sql.startsWith("SELECT") ? { rows: [assetRow(), assetRow("423e4567-e89b-42d3-a456-426614174000")] } : { rows: [] };
      },
      end: async () => {},
    }),
  });
  const first = await worker.fetch(catalogueUrl(creatorId, "?limit=1"), hyperdrive);
  const cursor = (await first.json()).nextCursor;
  const second = await worker.fetch(catalogueUrl(creatorId, "?limit=1&cursor=" + encodeURIComponent(cursor)), hyperdrive);
  assert.equal(second.status, 200);
  assert.equal(calls[3].values[2], "2026-12-30T10:00:00.000Z");
  assert.equal(calls[3].values[3], "323e4567-e89b-42d3-a456-426614174000");
});


test("playback session creation requires verified authentication", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({ createClient: () => ({ connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {} }) });
  const response = await worker.fetch(new Request("https://worker.test/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", { method: "POST" }), hyperdrive);
  assert.equal(response.status, 401);
  assert.equal(connected, false);
});

const assetId = "523e4567-e89b-42d3-a456-426614174000";
test("playback session creation stores only a token hash and sets an HttpOnly scoped cookie", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => {
        calls.push({ sql, values });
        return sql.includes("create_creator_library_playback_session") ? { rows: [{ created: true }] } : { rows: [] };
      },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request("https://worker.test/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", {
    method: "POST", headers: { Authorization: "Bearer " + "c".repeat(32) },
  }), { ...hyperdrive, SUPABASE_PROJECT_REF: "uqtrujlkxkvercdcdwml" });
  assert.equal(response.status, 201);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\/api\/creators\/.+\/playback/);
  const createCall = calls.find(call => call.sql.includes("create_creator_library_playback_session"));
  assert.ok(Buffer.isBuffer(createCall.values[4]));
  assert.equal(createCall.values[4].length, 32);
  assert.equal(createCall.values[1], memberId);
  assert.equal(createCall.values[2], creatorId);
  assert.equal(createCall.values[3], assetId);
});

test("playback session revocation is bound to the verified viewer", async () => {
  const calls = [];
  const worker = createCreatorLibraryWorker({
    verifyAccessToken: async () => memberId,
    createClient: () => ({
      connect: async () => {},
      query: async (sql, values) => { calls.push({ sql, values }); return { rows: [] }; },
      end: async () => {},
    }),
  });
  const response = await worker.fetch(new Request("https://worker.test/api/creators/" + creatorId + "/library/assets/" + assetId + "/playback-session", {
    method: "DELETE",
    headers: {
      Authorization: "Bearer " + "d".repeat(32),
      Cookie: "cl_playback=" + "e".repeat(43),
    },
  }), hyperdrive);
  assert.equal(response.status, 204);
  const revokeCall = calls.find(call => call.sql.includes("revoke_creator_library_playback_session"));
  assert.ok(revokeCall);
  assert.equal(revokeCall.values[1], memberId);
  assert.equal(revokeCall.values[2], creatorId);
  assert.equal(revokeCall.values[3], assetId);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
});


import { generateKeyPairSync } from "node:crypto";
const playbackAssetId = "623e4567-e89b-42d3-a456-426614174000";
const playbackUploadId = "723e4567-e89b-42d3-a456-426614174000";
const playbackCookie = "f".repeat(43);
function playbackEnv() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.privateKey.export({ format: "jwk" });
  jwk.kid = "creator-library-test-key";
  return {
    ...hyperdrive,
    SUPABASE_URL: "https://uqtrujlkxkvercdcdwml.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
    SUPABASE_PROJECT_REF: "uqtrujlkxkvercdcdwml",
    SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK: JSON.stringify(jwk),
  };
}
function playbackDbClient(calls) {
  return {
    connect: async () => {},
    query: async (sql, values) => {
      calls.push({ sql: sql.trim(), values });
      if (sql.includes("authorize_creator_library_playback_session")) {
        return { rows: [{ viewer_id: memberId, session_id: "823e4567-e89b-42d3-a456-426614174000" }] };
      }
      if (sql.includes("get_creator_library_playback_target")) {
        return { rows: [{
          asset_id: playbackAssetId, creator_id: creatorId,
          upload_session_id: playbackUploadId,
          object_key: creatorId + "/" + playbackUploadId + "/video.mp4",
          mime_type: "video/mp4", size_bytes: "8192",
        }] };
      }
      return { rows: [] };
    },
    end: async () => {},
  };
}

test("private playback requires a valid scoped session cookie", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {},
  }) });
  const response = await worker.fetch(request("/api/creators/" + creatorId + "/library/assets/" + playbackAssetId + "/playback"), hyperdrive);
  assert.equal(response.status, 401);
  assert.equal(connected, false);
});

test("private playback streams authorized MP4 with byte-range headers and an exact-object ES256 token", async () => {
  const calls = [];
  let requestedUrl, requestedOptions;
  const worker = createCreatorLibraryWorker({
    createClient: () => playbackDbClient(calls),
    fetchImpl: async (url, options) => {
      requestedUrl = url;
      requestedOptions = options;
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: { "Content-Type": "video/mp4", "Content-Length": "4", "Content-Range": "bytes 0-3/8192", "Accept-Ranges": "bytes" },
      });
    },
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creators/" + creatorId + "/library/assets/" + playbackAssetId + "/playback",
    { headers: { Cookie: "cl_playback=" + playbackCookie, Range: "bytes=0-3" } },
  ), playbackEnv());
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.equal(response.headers.get("content-range"), "bytes 0-3/8192");
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3, 4]);
  assert.equal(requestedOptions.method, "GET");
  assert.equal(requestedOptions.headers.Range, "bytes=0-3");
  assert.match(requestedUrl, /\/storage\/v1\/object\/authenticated\/creator-library-private\//);
  const jwt = requestedOptions.headers.Authorization.slice("Bearer ".length).split(".");
  assert.equal(jwt.length, 3);
  const jwtHeader = JSON.parse(Buffer.from(jwt[0], "base64url").toString());
  const claims = JSON.parse(Buffer.from(jwt[1], "base64url").toString());
  assert.equal(jwtHeader.alg, "ES256");
  assert.equal(claims.role, "private_media_creator_library_delivery_worker");
  assert.equal(claims.viewer_id, memberId);
  assert.equal(claims.creator_id, creatorId);
  assert.equal(claims.creator_library_asset_id, playbackAssetId);
  assert.equal(claims.storage_object_key, creatorId + "/" + playbackUploadId + "/video.mp4");
  assert.equal(claims.storage_bucket, "creator-library-private");
  assert.equal(claims.storage_operation, "select");
  assert.ok(calls.some(call => call.sql.includes("INSERT INTO private_media.creator_library_access_audit") && call.values[4] === "allow"));
});

test("private playback denies an expired session without contacting Storage", async () => {
  let storageCalled = false;
  const worker = createCreatorLibraryWorker({
    createClient: () => ({
      connect: async () => {},
      query: async sql => sql.includes("authorize_creator_library_playback_session") ? { rows: [] } : { rows: [] },
      end: async () => {},
    }),
    fetchImpl: async () => { storageCalled = true; return new Response(null, { status: 200 }); },
  });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creators/" + creatorId + "/library/assets/" + playbackAssetId + "/playback",
    { headers: { Cookie: "cl_playback=" + playbackCookie } },
  ), playbackEnv());
  assert.equal(response.status, 403);
  assert.equal(storageCalled, false);
});

test("private playback rejects multi-range requests", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({ createClient: () => ({
    connect: async () => { connected = true; }, query: async () => ({ rows: [] }), end: async () => {},
  }) });
  const response = await worker.fetch(new Request(
    "https://worker.test/api/creators/" + creatorId + "/library/assets/" + playbackAssetId + "/playback",
    { headers: { Cookie: "cl_playback=" + playbackCookie, Range: "bytes=0-1,4-5" } },
  ), hyperdrive);
  assert.equal(response.status, 416);
  assert.equal(connected, false);
});
