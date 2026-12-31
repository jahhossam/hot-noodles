import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryDeliveryTokenIssuer } from "../src/creator-library-delivery-token-issuer.js";

const ids = {
  viewerId: "11111111-1111-4111-8111-111111111111",
  creatorId: "22222222-2222-4222-8222-222222222222",
  assetId: "33333333-3333-4333-8333-333333333333",
  uploadSessionId: "44444444-4444-4444-8444-444444444444",
};
const subject = "55555555-5555-4555-8555-555555555555";
const secret = "test-only-delivery-signing-secret-at-least-32";
const request = {
  ...ids,
  objectKey: ids.creatorId + "/" + ids.uploadSessionId + "/video.mp4",
};

function decodePayload(token) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}

test("delivery token is short-lived and bound to one viewer, asset and final video key", async () => {
  const issue = createCreatorLibraryDeliveryTokenIssuer({
    legacyJwtSecret: secret,
    subject,
    storageProjectRef: "abcde-project",
    now: () => 1_800_000_000,
  });
  const token = await issue(request);
  const [header, payload, signature] = token.split(".");
  assert.ok(header);
  assert.ok(signature);
  assert.deepEqual(decodePayload(token), {
    role: "private_media_creator_library_delivery_worker",
    sub: subject,
    iat: 1_800_000_000,
    exp: 1_800_000_030,
    jti: decodePayload(token).jti,
    storage_operation: "select",
    storage_bucket: "creator-library-private",
    storage_object_key: request.objectKey,
    storage_project_ref: "abcde-project",
    viewer_id: ids.viewerId,
    creator_id: ids.creatorId,
    creator_library_asset_id: ids.assetId,
  });
});

test("delivery token rejects another object, invalid identity and long expiry", async () => {
  const issue = createCreatorLibraryDeliveryTokenIssuer({
    legacyJwtSecret: secret, subject, storageProjectRef: "abcde-project",
  });
  await assert.rejects(issue({ ...request, objectKey: "other/video.mp4" }), {
    code: "creator_library_delivery_token_scope_denied",
  });
  await assert.rejects(issue({ ...request, viewerId: "not-a-uuid" }), {
    code: "creator_library_delivery_token_scope_denied",
  });
  await assert.rejects(issue({ ...request, expiresInSeconds: 31 }), {
    code: "creator_library_delivery_token_scope_denied",
  });
});

test("delivery issuer requires a dedicated subject and project reference", () => {
  assert.throws(() => createCreatorLibraryDeliveryTokenIssuer({
    legacyJwtSecret: secret, subject: "bad", storageProjectRef: "abcde-project",
  }));
  assert.throws(() => createCreatorLibraryDeliveryTokenIssuer({
    legacyJwtSecret: secret, subject, storageProjectRef: "bad",
  }));
});
