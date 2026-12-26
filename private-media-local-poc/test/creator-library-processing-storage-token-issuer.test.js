import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createCreatorLibraryProcessingStorageTokenIssuer } from "../src/creator-library-storage-token-issuer.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadSessionId = "22222222-2222-4222-8222-222222222222";
const processingJobId = "33333333-3333-4333-8333-333333333333";
const leaseToken = "44444444-4444-4444-8444-444444444444";
const subject = "55555555-5555-4555-8555-555555555555";
const sourceKey = creatorId + "/" + uploadSessionId + "/source";
const videoKey = creatorId + "/" + uploadSessionId + "/video.mp4";
const posterKey = creatorId + "/" + uploadSessionId + "/poster.jpg";
const storageProjectRef = "hot-noodles-tus-ci";
const digest = "ab".repeat(32);

function signingJwk() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { ...pair.privateKey.export({ format: "jwk" }), kid: "creator-processing-test" };
}
function payload(token) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}
function issuer() {
  return createCreatorLibraryProcessingStorageTokenIssuer({
    signingJwk: signingJwk(), subject, now: () => 1_900_000_000,
  });
}

test("processing token scopes source reads to the active job and verified source metadata", async () => {
  const token = await issuer()({
    operation: "select", requestedBucketId: "creator-library-staging",
    creatorId, uploadSessionId, processingJobId, leaseToken,
    objectKey: sourceKey, contentType: "video/mp4", expectedSizeBytes: 12_345,
    expectedSha256: digest, storageProjectRef,
  });
  const claims = payload(token);
  assert.equal(claims.role, "private_media_creator_library_processing_storage_worker");
  assert.equal(claims.storage_operation, "select");
  assert.equal(claims.storage_bucket, "creator-library-staging");
  assert.equal(claims.storage_object_key, sourceKey);
  assert.equal(claims.storage_content_type, "video/mp4");
  assert.equal(claims.storage_expected_size_bytes, "12345");
  assert.equal(claims.storage_expected_sha256, digest);
  assert.equal(claims.storage_project_ref, storageProjectRef);
  assert.equal(claims.creator_library_processing_job_id, processingJobId);
  assert.equal(claims.creator_library_processing_lease_token, leaseToken);
  assert.equal(claims.exp - claims.iat, 60);
});

test("processing token scopes final video and poster create/read to deterministic paths", async () => {
  const issue = issuer();
  for (const [key, type, size] of [[videoKey, "video/mp4", 500_000], [posterKey, "image/jpeg", 45_000]]) {
    for (const operation of ["insert", "select"]) {
      const token = await issue({
        operation, requestedBucketId: "creator-library-private",
        creatorId, uploadSessionId, processingJobId, leaseToken,
        objectKey: key, contentType: type, expectedSizeBytes: size,
        expectedSha256: digest, storageProjectRef,
      });
      const claims = payload(token);
      assert.equal(claims.storage_bucket, "creator-library-private");
      assert.equal(claims.storage_object_key, key);
      assert.equal(claims.storage_content_type, type);
      assert.equal(claims.storage_expected_size_bytes, String(size));
      assert.equal(claims.storage_operation, operation);
    }
  }
});

test("processing token rejects wrong paths, buckets, operations, metadata and lease identities", async () => {
  const issue = issuer();
  const valid = {
    operation: "insert", requestedBucketId: "creator-library-private",
    creatorId, uploadSessionId, processingJobId, leaseToken,
    objectKey: videoKey, contentType: "video/mp4", expectedSizeBytes: 50_000,
    expectedSha256: digest, storageProjectRef,
  };
  for (const patch of [
    { requestedBucketId: "public" },
    { operation: "delete" },
    { objectKey: creatorId + "/other/video.mp4" },
    { objectKey: sourceKey, operation: "insert", requestedBucketId: "creator-library-staging" },
    { objectKey: posterKey, contentType: "video/mp4" },
    { objectKey: videoKey, contentType: "image/jpeg" },
    { expectedSizeBytes: 2_000_000_001 },
    { expectedSha256: "bad" },
    { storageProjectRef: "bad ref" },
    { objectKey: posterKey, contentType: "image/jpeg", expectedSizeBytes: 2_000_001 },
    { processingJobId: "not-a-uuid" },
    { leaseToken: "not-a-uuid" },
    { expiresInSeconds: 61 },
  ]) {
    await assert.rejects(issue({ ...valid, ...patch }), /scope/);
  }
});
