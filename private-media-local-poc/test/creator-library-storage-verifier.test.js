import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCreatorLibraryStorageVerifier } from "../src/creator-library-storage-verifier.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadSessionId = "22222222-2222-4222-8222-222222222222";
const subject = "33333333-3333-4333-8333-333333333333";
const bytes = Buffer.from("verified private video bytes");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const objectKey = creatorId + "/" + uploadSessionId + "/source";
const expected = {
  creatorId, uploadSessionId,
  bucketId: "creator-library-staging",
  objectKey,
  expectedContentType: "video/mp4",
  expectedSizeBytes: bytes.length,
  expectedSha256: sha256,
};

function verifier(fetchImpl, overrides = {}) {
  return createCreatorLibraryStorageVerifier({
    projectUrl: "https://project.example",
    publishableKey: "public-test-key",
    tokenIssuerOptions: {
      legacyJwtSecret: "local-test-secret-that-is-at-least-32-bytes-long",
      subject,
      now: () => 1_800_000_000,
    },
    fetchImpl,
    ...overrides,
  });
}

test("verifier streams exact private bytes and returns observed size and SHA-256", async () => {
  let request;
  const check = verifier(async (url, init) => {
    request = { url: String(url), init };
    return new Response(bytes, { headers: { "content-type": "video/mp4" } });
  });
  const result = await check.verifyStagingObject(expected);
  assert.equal(result.contentType, "video/mp4");
  assert.equal(result.actualSizeBytes, bytes.length);
  assert.equal(result.actualSha256, sha256);
  assert.match(request.url, /\/storage\/v1\/object\/creator-library-staging\//);
  assert.equal(request.init.method, "GET");
  assert.equal(request.init.cache, "no-store");
  assert.equal(request.init.headers.apikey, "public-test-key");
  const payload = JSON.parse(Buffer.from(request.init.headers.authorization.split(".")[1], "base64url").toString("utf8"));
  assert.equal(payload.role, "private_media_creator_library_storage_worker");
  assert.equal(payload.storage_object_key, objectKey);
  assert.equal(payload.creator_library_upload_session_id, uploadSessionId);
});

test("verifier rejects wrong MIME, wrong length, oversize bytes and checksum mismatch", async () => {
  const wrongMime = verifier(async () => new Response(bytes, { headers: { "content-type": "application/octet-stream" } }));
  await assert.rejects(wrongMime.verifyStagingObject(expected), { status: 422, code: "creator_library_storage_mime_mismatch" });

  const wrongLength = verifier(async () => new Response(bytes, { headers: { "content-type": "video/mp4", "content-length": String(bytes.length + 1) } }));
  await assert.rejects(wrongLength.verifyStagingObject(expected), { status: 422, code: "creator_library_storage_size_mismatch" });

  const oversized = verifier(async () => new Response(Buffer.concat([bytes, Buffer.from("x")]), { headers: { "content-type": "video/mp4" } }));
  await assert.rejects(oversized.verifyStagingObject({ ...expected, expectedSizeBytes: bytes.length }), { status: 422, code: "creator_library_upload_too_large" });

  const wrongHash = verifier(async () => new Response(bytes, { headers: { "content-type": "video/mp4" } }));
  await assert.rejects(wrongHash.verifyStagingObject({ ...expected, expectedSha256: "b".repeat(64) }), { status: 422, code: "creator_library_storage_integrity_mismatch" });
});

test("verifier rejects wrong owner/path before contacting Storage", async () => {
  let calls = 0;
  const check = verifier(async () => { calls += 1; return new Response(bytes); });
  await assert.rejects(check.verifyStagingObject({ ...expected, objectKey: "other/owner/source" }), {
    status: 400, code: "creator_library_storage_verification_scope_invalid",
  });
  assert.equal(calls, 0);
});

test("verifier fails closed when private Storage cannot be read", async () => {
  const missing = verifier(async () => new Response("missing", { status: 404 }));
  await assert.rejects(missing.verifyStagingObject(expected), {
    status: 422, code: "creator_library_storage_read_failed",
  });
});
