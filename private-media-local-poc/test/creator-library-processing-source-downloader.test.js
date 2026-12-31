import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createCreatorLibraryProcessingSourceDownloader } from "../src/creator-library-processing-source-downloader.js";

const creatorId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const jobId = "33333333-3333-4333-8333-333333333333";
const leaseToken = "44444444-4444-4444-8444-444444444444";
const bytes = Buffer.from("verified sample video bytes");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const input = {
  creatorId, sessionId, stagingBucket: "creator-library-staging",
  stagingObjectKey: creatorId + "/" + sessionId + "/source",
  contentType: "video/mp4", expectedSizeBytes: bytes.length, expectedSha256: sha256,
};

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "creator-library-source-"));
  return { path: join(directory, "source.bin"), cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

test("downloads only the exact leased staging object and verifies size plus SHA-256", async () => {
  const temp = fixture();
  try {
    const tokens = [];
    let requestedUrl;
    const download = createCreatorLibraryProcessingSourceDownloader({
      supabaseUrl: "https://project.supabase.co", publishableKey: "publishable-key",
      projectRef: "project-ref-12345",
      issueToken: async args => { tokens.push(args); return "short-lived-processing-token"; },
      fetchImpl: async (url, options) => {
        requestedUrl = url;
        assert.equal(options.headers.Authorization, "Bearer short-lived-processing-token");
        return new Response(Readable.toWeb(Readable.from([bytes])), { status: 200 });
      },
    });
    const result = await download({
      input, destinationPath: temp.path, jobId, leaseToken, signal: new AbortController().signal,
    });
    assert.deepEqual(result, { sizeBytes: bytes.length, sha256 });
    assert.deepEqual(readFileSync(temp.path), bytes);
    assert.equal(requestedUrl, "https://project.supabase.co/storage/v1/object/authenticated/creator-library-staging/" + creatorId + "/" + sessionId + "/source");
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].operation, "select");
    assert.equal(tokens[0].processingJobId, jobId);
    assert.equal(tokens[0].leaseToken, leaseToken);
    assert.equal(tokens[0].expectedSha256, sha256);
  } finally {
    temp.cleanup();
  }
});

test("rejects checksum mismatch and does not report source as verified", async () => {
  const temp = fixture();
  try {
    const download = createCreatorLibraryProcessingSourceDownloader({
      supabaseUrl: "https://project.supabase.co", publishableKey: "key",
      projectRef: "project-ref-12345", issueToken: async () => "token",
      fetchImpl: async () => new Response(bytes, { status: 200 }),
    });
    await assert.rejects(download({
      input: { ...input, expectedSha256: "0".repeat(64) },
      destinationPath: temp.path, jobId, leaseToken, signal: new AbortController().signal,
    }), { code: "processing_source_checksum_mismatch" });
  } finally {
    temp.cleanup();
  }
});

test("rejects an object larger than the expected size during streaming", async () => {
  const temp = fixture();
  try {
    const download = createCreatorLibraryProcessingSourceDownloader({
      supabaseUrl: "https://project.supabase.co", publishableKey: "key",
      projectRef: "project-ref-12345", issueToken: async () => "token",
      fetchImpl: async () => new Response(Buffer.concat([bytes, Buffer.from("extra")]), { status: 200 }),
    });
    await assert.rejects(download({
      input, destinationPath: temp.path, jobId, leaseToken, signal: new AbortController().signal,
    }), { code: "processing_source_size_mismatch" });
  } finally {
    temp.cleanup();
  }
});

test("refuses arbitrary buckets, object paths and expired lease metadata before network access", async () => {
  const temp = fixture();
  try {
    let calls = 0;
    const download = createCreatorLibraryProcessingSourceDownloader({
      supabaseUrl: "https://project.supabase.co", publishableKey: "key",
      projectRef: "project-ref-12345", issueToken: async () => "token",
      fetchImpl: async () => { calls += 1; return new Response(bytes); },
    });
    await assert.rejects(download({
      input: { ...input, stagingObjectKey: "other-user/source" },
      destinationPath: temp.path, jobId, leaseToken, signal: new AbortController().signal,
    }), { code: "processing_source_metadata_invalid" });
    assert.equal(calls, 0);
  } finally {
    temp.cleanup();
  }
});
