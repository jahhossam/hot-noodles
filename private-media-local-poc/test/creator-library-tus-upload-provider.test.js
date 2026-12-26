import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryTusUploadProvider } from "../src/creator-library-tus-upload-provider.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadId = "22222222-2222-4222-8222-222222222222";
const expiresAt = "2026-12-26T09:00:00.000Z";

function validInput(overrides = {}) {
  return {
    actorId: creatorId,
    creatorId,
    uploadId,
    bucketId: "creator-library-staging",
    objectKey: creatorId + "/" + uploadId + "/source",
    contentType: "video/mp4",
    sizeBytes: 1024,
    expiresAt,
    ...overrides,
  };
}

test("provider returns exact private TUS endpoint and creator-owned object metadata without credentials", async () => {
  const provider = createCreatorLibraryTusUploadProvider({
    supabaseUrl: "https://project.example",
    now: () => Date.parse("2026-12-26T08:00:00.000Z"),
  });
  const result = await provider.createUpload(validInput());
  assert.equal(result.endpoint, "https://project.example/storage/v1/upload/resumable");
  assert.deepEqual(result.metadata, {
    bucketName: "creator-library-staging",
    objectName: creatorId + "/" + uploadId + "/source",
    contentType: "video/mp4",
    cacheControl: "3600",
  });
  assert.equal(result.authMode, "supabase-user");
  assert.equal(result.headers["x-upsert"], "false");
  assert.equal("authorization" in result, false);
  assert.equal("token" in result, false);
});

test("provider rejects cross-owner identity, client-selected paths and bucket changes", async () => {
  const provider = createCreatorLibraryTusUploadProvider({
    supabaseUrl: "https://project.example",
    now: () => Date.parse("2026-12-26T08:00:00.000Z"),
  });
  for (const input of [
    validInput({ actorId: "44444444-4444-4444-8444-444444444444" }),
    validInput({ objectKey: "someone-elses/path/source" }),
    validInput({ bucketId: "public" }),
    validInput({ objectKey: creatorId + "/" + uploadId + "/../other" }),
  ]) {
    await assert.rejects(provider.createUpload(input), { code: "creator_library_tus_scope_invalid" });
  }
});

test("provider rejects unsupported content types, oversize files and expired sessions", async () => {
  const provider = createCreatorLibraryTusUploadProvider({
    supabaseUrl: "https://project.example",
    maxUploadBytes: 2048,
    now: () => Date.parse("2026-12-26T08:00:00.000Z"),
  });
  for (const input of [
    validInput({ contentType: "application/octet-stream" }),
    validInput({ sizeBytes: 2049 }),
    validInput({ expiresAt: "2026-12-26T07:59:59.000Z" }),
  ]) {
    await assert.rejects(provider.createUpload(input), { code: "creator_library_tus_scope_invalid" });
  }
});

test("provider requires HTTPS except loopback and validates maximum upload configuration", () => {
  assert.throws(() => createCreatorLibraryTusUploadProvider({ supabaseUrl: "http://storage.example" }), /HTTPS/);
  assert.throws(() => createCreatorLibraryTusUploadProvider({
    supabaseUrl: "https://project.example", maxUploadBytes: 3 * 1024 * 1024 * 1024,
  }), /configuration is invalid/);
  assert.doesNotThrow(() => createCreatorLibraryTusUploadProvider({ supabaseUrl: "http://127.0.0.1:54321" }));
});
