import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createCreatorLibraryCleanupStorageTokenIssuer } from "../src/creator-library-storage-token-issuer.js";
import { createCreatorLibraryStorageCleanup } from "../src/creator-library-storage-cleanup.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadSessionId = "22222222-2222-4222-8222-222222222222";
const cleanupJobId = "33333333-3333-4333-8333-333333333333";
const leaseToken = "44444444-4444-4444-8444-444444444444";
const objectKey = creatorId + "/" + uploadSessionId + "/source";
const subject = "55555555-5555-4555-8555-555555555555";

function signingJwk() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { ...pair.privateKey.export({ format: "jwk" }), kid: "creator-cleanup-test" };
}

function decodePayload(token) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}

const job = {
  id: cleanupJobId, uploadSessionId, creatorId,
  stagingBucket: "creator-library-staging", stagingObjectKey: objectKey,
  state: "processing", leaseToken,
};

test("cleanup JWT is DELETE-only, exact-object, exact-job and <=60 seconds", async () => {
  const issuer = createCreatorLibraryCleanupStorageTokenIssuer({
    signingJwk: signingJwk(), subject, now: () => 1_900_000_000,
  });
  const token = await issuer({
    operation: "delete", requestedBucketId: "creator-library-staging",
    creatorId, uploadSessionId, cleanupJobId, leaseToken, objectKey,
  });
  const payload = decodePayload(token);
  assert.equal(payload.role, "private_media_creator_library_cleanup_worker");
  assert.equal(payload.storage_operation, "delete");
  assert.equal(payload.storage_bucket, "creator-library-staging");
  assert.equal(payload.storage_object_key, objectKey);
  assert.equal(payload.creator_library_cleanup_job_id, cleanupJobId);
  assert.equal(payload.creator_library_cleanup_lease_token, leaseToken);
  assert.equal(payload.exp - payload.iat, 60);
  await assert.rejects(issuer({
    operation: "select", requestedBucketId: "creator-library-staging",
    creatorId, uploadSessionId, cleanupJobId, leaseToken, objectKey,
  }), /lease|scope/);
  await assert.rejects(issuer({
    operation: "delete", requestedBucketId: "creator-library-staging",
    creatorId, uploadSessionId, cleanupJobId, leaseToken, objectKey: "other/object",
  }), /lease|scope/);
  await assert.rejects(issuer({
    operation: "delete", requestedBucketId: "creator-library-staging",
    creatorId, uploadSessionId, cleanupJobId, leaseToken, objectKey, expiresInSeconds: 61,
  }), /lease|scope/);
});

test("cleanup Storage adapter sends DELETE for only the server-generated staging key", async () => {
  const calls = [];
  const adapter = createCreatorLibraryStorageCleanup({
    projectUrl: "https://example.supabase.co",
    publishableKey: "publishable-test",
    tokenIssuer: async input => {
      calls.push(["token", input]);
      return "scoped-cleanup-jwt";
    },
    fetchImpl: async (url, options) => {
      calls.push(["fetch", String(url), options]);
      return { ok: true, status: 200 };
    },
  });
  const result = await adapter.deleteStagingObject({ cleanupJob: job });
  assert.deepEqual(result, { deleted: true, alreadyAbsent: false });
  assert.equal(calls[0][1].operation, "delete");
  assert.equal(calls[0][1].cleanupJobId, cleanupJobId);
  assert.equal(calls[1][2].method, "DELETE");
  assert.equal(calls[1][2].headers.Authorization, "Bearer scoped-cleanup-jwt");
  assert.equal(calls[1][2].headers.apikey, "publishable-test");
  assert.equal(calls[1][1], "https://example.supabase.co/storage/v1/object/creator-library-staging/" + objectKey);
});

test("missing staging objects are treated as idempotently cleaned", async () => {
  const adapter = createCreatorLibraryStorageCleanup({
    projectUrl: "https://example.supabase.co",
    publishableKey: "publishable-test",
    tokenIssuer: async () => "scoped",
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  assert.deepEqual(await adapter.deleteStagingObject({ cleanupJob: job }), {
    deleted: false, alreadyAbsent: true,
  });
});

test("cleanup adapter refuses wrong object, wrong bucket or non-processing jobs before Storage", async () => {
  let fetches = 0;
  const adapter = createCreatorLibraryStorageCleanup({
    projectUrl: "https://example.supabase.co",
    publishableKey: "publishable-test",
    tokenIssuer: async () => "scoped",
    fetchImpl: async () => { fetches += 1; return { ok: true, status: 200 }; },
  });
  await assert.rejects(adapter.deleteStagingObject({ cleanupJob: { ...job, state: "queued" } }), /lease|scope/);
  await assert.rejects(adapter.deleteStagingObject({ cleanupJob: { ...job, stagingBucket: "public" } }), /lease|scope/);
  await assert.rejects(adapter.deleteStagingObject({ cleanupJob: { ...job, stagingObjectKey: "public/escape" } }), /lease|scope/);
  assert.equal(fetches, 0);
});
