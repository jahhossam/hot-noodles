import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createCreatorLibraryUploadHandler } from "../src/creator-library-upload-http.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadId = "22222222-2222-4222-8222-222222222222";
const jobId = "33333333-3333-4333-8333-333333333333";
const sha256 = "a".repeat(64);
const nowValue = new Date("2026-12-26T08:00:00.000Z");
const upload = (overrides = {}) => ({
  id: uploadId, creatorId, createdBy: creatorId,
  stagingBucket: "creator-library-staging",
  stagingObjectKey: creatorId + "/" + uploadId + "/source",
  expectedContentType: "video/mp4", expectedSizeBytes: 1024,
  expectedSha256: sha256, state: "created",
  expiresAt: "2026-12-26T08:30:00.000Z",
  createdAt: nowValue.toISOString(), updatedAt: nowValue.toISOString(),
  uploadedAt: null, processedAt: null, failureCode: null,
  ...overrides,
});

function request(method, url, body, token = "valid-test-access-token") {
  const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const stream = Readable.from(bytes.length ? [bytes] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = {
    authorization: token ? "Bearer " + token : undefined,
    "content-type": "application/json",
  };
  return stream;
}

function response() {
  return {
    status: null, headers: null, body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; },
    json() { return JSON.parse(this.body); },
  };
}

function dependencies(overrides = {}) {
  const calls = [];
  let current = upload();
  const repository = {
    async createUploadSession(input) {
      calls.push(["createUploadSession", input]);
      current = upload({ expectedContentType: input.contentType, expectedSizeBytes: input.sizeBytes, expectedSha256: input.sha256 });
      return current;
    },
    async getUploadSession(input) {
      calls.push(["getUploadSession", input]);
      return input.creatorId === creatorId ? current : null;
    },
    async markUploadComplete(input) {
      calls.push(["markUploadComplete", input]);
      current = upload({ state: "uploaded", uploadedAt: input.uploadedAt });
      return current;
    },
    async enqueueProcessing(input) {
      calls.push(["enqueueProcessing", input]);
      current = upload({ state: "processing", uploadedAt: nowValue.toISOString() });
      return { upload: current, job: { id: jobId, state: "queued" } };
    },
    async cancelUploadSession(input) {
      calls.push(["cancelUploadSession", input]);
      return {
        uploadState: "cancelled",
        cleanupJob: { id: "55555555-5555-4555-8555-555555555555", state: "queued" },
      };
    },
  };
  const tusUploads = {
    async createUpload(input) {
      calls.push(["createUpload", input]);
      return {
        endpoint: "https://example.supabase.co/storage/v1/upload/resumable",
        metadata: {
          bucketName: input.bucketId,
          objectName: input.objectKey,
          contentType: input.contentType,
        },
        expiresAt: input.expiresAt,
        authMode: "supabase-user",
        maxUploadBytes: 2_000_000_000,
      };
    },
  };
  const storageVerifier = {
    async verifyStagingObject(input) {
      calls.push(["verifyStagingObject", input]);
      return { contentType: "video/mp4", actualSizeBytes: 1024, actualSha256: sha256 };
    },
  };
  const handler = createCreatorLibraryUploadHandler({
    verifyAccessToken: async token => {
      calls.push(["verifyAccessToken", token]);
      if (token !== "valid-test-access-token") throw Object.assign(new Error("invalid"), { status: 401 });
      return creatorId;
    },
    repository, tusUploads, storageVerifier,
    now: () => new Date(nowValue),
    ...overrides,
  });
  return { handler, calls, repository, tusUploads, storageVerifier, get current() { return current; } };
}

test("create upload binds the session to the authenticated creator and returns only scoped TUS configuration", async () => {
  const deps = dependencies();
  const res = response();
  assert.equal(await deps.handler(
    request("POST", "/api/creators/" + creatorId + "/library/uploads", {
      contentType: "video/mp4", sizeBytes: 1024, sha256,
    }), res,
  ), true);
  assert.equal(res.status, 201);
  const body = res.json();
  assert.equal(body.upload.uploadId, uploadId);
  assert.equal(body.tus.authMode, "supabase-user");
  assert.equal(body.tus.metadata.objectName, creatorId + "/" + uploadId + "/source");
  assert.equal("authorization" in body.tus, false);
  assert.equal("stagingObjectKey" in body.upload, false);
  assert.equal(deps.calls.find(call => call[0] === "createUploadSession")[1].createdBy, creatorId);
});

test("another authenticated user cannot create an upload for the creator", async () => {
  const deps = dependencies({
    verifyAccessToken: async () => "44444444-4444-4444-8444-444444444444",
  });
  const res = response();
  await deps.handler(request("POST", "/api/creators/" + creatorId + "/library/uploads", {
    contentType: "video/mp4", sizeBytes: 1024,
  }), res);
  assert.equal(res.status, 403);
  assert.equal(deps.calls.some(call => call[0] === "createUploadSession"), false);
});

test("missing bearer token is rejected before repository access", async () => {
  const deps = dependencies();
  const res = response();
  await deps.handler(request("GET", "/api/creator-library/uploads/" + uploadId, undefined, null), res);
  assert.equal(res.status, 401);
  assert.equal(deps.calls.some(call => call[0] === "getUploadSession"), false);
});

test("creator can read only their own upload session and response omits Storage keys", async () => {
  const deps = dependencies();
  const res = response();
  await deps.handler(request("GET", "/api/creator-library/uploads/" + uploadId), res);
  assert.equal(res.status, 200);
  assert.equal(res.json().upload.uploadId, uploadId);
  assert.equal("stagingObjectKey" in res.json().upload, false);
});

test("completion verifies server-observed object metadata before atomically queueing processing", async () => {
  const deps = dependencies();
  const res = response();
  await deps.handler(request("POST", "/api/creator-library/uploads/" + uploadId + "/complete"), res);
  assert.equal(res.status, 202);
  assert.equal(res.json().processing, true);
  assert.equal(res.json().jobId, jobId);
  const verifyIndex = deps.calls.findIndex(call => call[0] === "verifyStagingObject");
  const markIndex = deps.calls.findIndex(call => call[0] === "markUploadComplete");
  const queueIndex = deps.calls.findIndex(call => call[0] === "enqueueProcessing");
  assert.ok(verifyIndex >= 0 && markIndex > verifyIndex && queueIndex > markIndex);
  assert.equal(deps.calls[verifyIndex][1].objectKey, creatorId + "/" + uploadId + "/source");
});

test("completion rejects Storage metadata mismatch without marking or queueing", async () => {
  const deps = dependencies({
    storageVerifier: {
      async verifyStagingObject() {
        return { contentType: "video/mp4", actualSizeBytes: 999, actualSha256: sha256 };
      },
    },
  });
  const res = response();
  await deps.handler(request("POST", "/api/creator-library/uploads/" + uploadId + "/complete"), res);
  assert.equal(res.status, 422);
  assert.equal(deps.calls.some(call => call[0] === "markUploadComplete"), false);
  assert.equal(deps.calls.some(call => call[0] === "enqueueProcessing"), false);
});

test("repeated completion of a processing upload is idempotent", async () => {
  const deps = dependencies();
  const res = response();
  deps.repository.getUploadSession = async () => upload({ state: "processing", uploadedAt: nowValue.toISOString() });
  await deps.handler(request("POST", "/api/creator-library/uploads/" + uploadId + "/complete"), res);
  assert.equal(res.status, 202);
  assert.equal(res.json().processing, true);
  assert.equal(deps.calls.some(call => call[0] === "verifyStagingObject"), false);
});

test("creator cancellation immediately revokes upload and returns queued exact-object cleanup status", async () => {
  const deps = dependencies();
  const res = response();
  await deps.handler(request("DELETE", "/api/creator-library/uploads/" + uploadId), res);
  assert.equal(res.status, 202);
  assert.equal(res.json().upload.state, "cancelled");
  assert.equal(res.json().cleanup.state, "queued");
  assert.equal(deps.calls.some(call => call[0] === "cancelUploadSession"), true);
  assert.equal(deps.calls.some(call => call[0] === "getUploadSession"), false);
});

test("processed uploads cannot be cancelled", async () => {
  const deps = dependencies({
    repository: undefined,
  });
  deps.repository.cancelUploadSession = async () => ({
    uploadState: "processed", cleanupJob: null,
  });
  const res = response();
  await deps.handler(request("DELETE", "/api/creator-library/uploads/" + uploadId), res);
  assert.equal(res.status, 409);
});

test("unknown routes are left for the parent server", async () => {
  const deps = dependencies();
  const res = response();
  assert.equal(await deps.handler(request("GET", "/api/not-a-creator-library-route"), res), false);
  assert.equal(res.status, null);
});
