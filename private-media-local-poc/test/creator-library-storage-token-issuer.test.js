import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createCreatorLibraryStorageTokenIssuer } from "../src/creator-library-storage-token-issuer.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadSessionId = "22222222-2222-4222-8222-222222222222";
const subject = "33333333-3333-4333-8333-333333333333";
const secret = "local-test-secret-that-is-at-least-32-bytes-long";
const objectKey = creatorId + "/" + uploadSessionId + "/source";

function decode(part) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

test("issuer creates a short-lived exact-session read-only custom-role JWT", async () => {
  const issuer = createCreatorLibraryStorageTokenIssuer({
    legacyJwtSecret: secret,
    subject,
    now: () => 1_800_000_000,
  });
  const token = await issuer({
    operation: "select",
    requestedBucketId: "creator-library-staging",
    creatorId,
    uploadSessionId,
    objectKey,
    expiresInSeconds: 60,
  });
  const [headerPart, payloadPart, signature] = token.split(".");
  const header = decode(headerPart);
  const payload = decode(payloadPart);
  assert.equal(header.alg, "HS256");
  assert.equal(payload.role, "private_media_creator_library_storage_worker");
  assert.equal(payload.sub, subject);
  assert.equal(payload.storage_operation, "select");
  assert.equal(payload.storage_bucket, "creator-library-staging");
  assert.equal(payload.storage_object_key, objectKey);
  assert.equal(payload.creator_id, creatorId);
  assert.equal(payload.creator_library_upload_session_id, uploadSessionId);
  assert.equal(payload.exp - payload.iat, 60);
  const expected = createHmac("sha256", secret).update(headerPart + "." + payloadPart).digest("base64url");
  assert.equal(signature, expected);
});

test("issuer rejects write operations, other buckets, other keys and excessive token lifetimes", async () => {
  const issuer = createCreatorLibraryStorageTokenIssuer({
    legacyJwtSecret: secret,
    subject,
    now: () => 1_800_000_000,
  });
  for (const input of [
    { operation: "insert" },
    { operation: "delete" },
    { requestedBucketId: "private-media" },
    { objectKey: creatorId + "/" + uploadSessionId + "/other" },
    { expiresInSeconds: 61 },
  ]) {
    await assert.rejects(issuer({
      operation: "select",
      requestedBucketId: "creator-library-staging",
      creatorId,
      uploadSessionId,
      objectKey,
      expiresInSeconds: 60,
      ...input,
    }), { code: "creator_library_storage_token_scope_denied" });
  }
});

test("issuer fails closed without a dedicated subject and signing key", () => {
  assert.throws(() => createCreatorLibraryStorageTokenIssuer({ subject }), /ES256 private JWK/);
  assert.throws(() => createCreatorLibraryStorageTokenIssuer({ legacyJwtSecret: secret }), /subject/);
});
