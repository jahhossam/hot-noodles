import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCreatorLibraryProcessingOutputRegistry } from "../src/creator-library-processing-output-registry.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const uploadSessionId = "22222222-2222-4222-8222-222222222222";
const processingJobId = "33333333-3333-4333-8333-333333333333";
const leaseToken = "44444444-4444-4444-8444-444444444444";
const mediaId = "55555555-5555-4555-8555-555555555555";
const sha256 = "a".repeat(64);

function makeFixture() {
  const directory = mkdtempSync(join(tmpdir(), "creator-library-output-"));
  const filePath = join(directory, "verified-video.mp4");
  writeFileSync(filePath, Buffer.alloc(4096, 7));
  return { filePath, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
async function consumeBody(body) {
  if (body) for await (const _chunk of body) {}
}
const base = {
  kind: "video", creatorId, uploadSessionId, processingJobId, leaseToken,
  sizeBytes: 4096, sha256,
};

test("uploads and registers one exact final MP4 using the processing lease token", async () => {
  const fixture = makeFixture();
  try {
    const issued = [];
    const calls = [];
    const registry = createCreatorLibraryProcessingOutputRegistry({
      supabaseUrl: "https://project.supabase.co",
      publishableKey: "publishable-test-key",
      projectRef: "project-ref-12345",
      issueToken: async input => { issued.push(input); return "scoped-" + input.operation; },
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        if (url.includes("/storage/v1/object/creator-library-private/")) {
          await consumeBody(options.body);
          return new Response(null, { status: 200 });
        }
        return Response.json(mediaId, { status: 200 });
      },
    });
    const result = await registry.registerOutput({ ...base, filePath: fixture.filePath });
    assert.equal(result.mediaId, mediaId);
    assert.equal(result.objectKey, creatorId + "/" + uploadSessionId + "/video.mp4");
    assert.equal(result.contentType, "video/mp4");
    assert.equal(result.uploaded, true);
    assert.equal(issued.length, 1);
    assert.equal(issued[0].operation, "insert");
    assert.equal(issued[0].requestedBucketId, "creator-library-private");
    assert.equal(issued[0].objectKey, result.objectKey);
    assert.equal(issued[0].expectedSha256, sha256);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.method, "POST");
    assert.equal(calls[0].options.headers["x-upsert"], "false");
    assert.equal(calls[0].options.headers.Authorization, "Bearer scoped-insert");
    assert.equal(calls[1].url, "https://project.supabase.co/rest/v1/rpc/register_creator_library_media_object");
    assert.equal(calls[1].options.headers.Authorization, "Bearer scoped-insert");
    const body = JSON.parse(calls[1].options.body);
    assert.equal(body.p_owner_id, creatorId);
    assert.equal(body.p_object_key, result.objectKey);
    assert.equal(body.p_checksum_sha256, sha256);
  } finally {
    fixture.cleanup();
  }
});

test("does not overwrite an existing deterministic object and verifies it before idempotent registration", async () => {
  const fixture = makeFixture();
  try {
    const operations = [];
    const registry = createCreatorLibraryProcessingOutputRegistry({
      supabaseUrl: "https://project.supabase.co",
      publishableKey: "publishable-test-key",
      projectRef: "project-ref-12345",
      issueToken: async input => { operations.push(input.operation); return "token-" + input.operation; },
      fetchImpl: async (url, options) => {
        if (options.method === "POST" && url.includes("/storage/v1/object/")) {
          await consumeBody(options.body);
          return new Response("already exists", { status: 409 });
        }
        if (url.includes("/rest/v1/rpc/")) return Response.json(mediaId, { status: 200 });
        if (options.method === "HEAD") return new Response(null, {
          status: 200, headers: { "Content-Length": "4096", "Content-Type": "video/mp4" },
        });
        throw new Error("Unexpected request");
      },
    });
    const result = await registry.registerOutput({ ...base, filePath: fixture.filePath });
    assert.equal(result.mediaId, mediaId);
    assert.equal(result.uploaded, false);
    assert.deepEqual(operations, ["insert", "select"]);
  } finally {
    fixture.cleanup();
  }
});

test("rejects oversized, malformed and unsupported output before issuing a Storage token", async () => {
  const fixture = makeFixture();
  try {
    let issued = 0;
    const registry = createCreatorLibraryProcessingOutputRegistry({
      supabaseUrl: "https://project.supabase.co", publishableKey: "key",
      projectRef: "project-ref-12345",
      issueToken: async () => { issued += 1; return "token"; },
      fetchImpl: async () => { throw new Error("must not call Storage"); },
    });
    await assert.rejects(registry.registerOutput({ ...base, filePath: fixture.filePath, sizeBytes: 221 * 1024 * 1024 }), /verified limit/);
    await assert.rejects(registry.registerOutput({ ...base, filePath: fixture.filePath, sha256: "bad" }), /metadata is invalid/);
    await assert.rejects(registry.registerOutput({ ...base, filePath: fixture.filePath, kind: "source" }), /kind is not supported/);
    assert.equal(issued, 0);
  } finally {
    fixture.cleanup();
  }
});

test("rejects a mismatched existing deterministic object without registering it", async () => {
  const fixture = makeFixture();
  try {
    const urls = [];
    const registry = createCreatorLibraryProcessingOutputRegistry({
      supabaseUrl: "https://project.supabase.co", publishableKey: "key",
      projectRef: "project-ref-12345",
      issueToken: async input => "token-" + input.operation,
      fetchImpl: async (url, options) => {
        urls.push(url);
        if (options.method === "POST" && url.includes("/storage/v1/object/")) {
          await consumeBody(options.body);
          return new Response("exists", { status: 409 });
        }
        return new Response(null, { status: 200, headers: { "Content-Length": "3", "Content-Type": "video/mp4" } });
      },
    });
    await assert.rejects(registry.registerOutput({ ...base, filePath: fixture.filePath }), { code: "creator_library_output_conflict" });
    assert.equal(urls.length, 2);
    assert.ok(!urls.some(url => url.includes("/rpc/")));
  } finally {
    fixture.cleanup();
  }
});
