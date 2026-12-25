import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSupabaseViewOnceStorage } from "../src/supabase-view-once-storage.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const jwt = "header.payload.signature";
const config = tokenProvider => ({
  projectUrl: "https://example.supabase.co",
  bucketId: "private-media",
  publishableKey: "sb_publishable_test",
  tokenProvider,
});

test("downloads only with an exact-object scoped token and enforces byte limits", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-storage-test-"));
  const target = path.join(root, "source.mp4");
  const body = Buffer.from("synthetic source");
  const issued = [];
  const storage = createSupabaseViewOnceStorage({
    ...config(async claims => { issued.push(claims); return jwt; }),
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://example.supabase.co/storage/v1/object/private-media/private/view-once/source.mp4");
      assert.equal(options.headers.authorization, `Bearer ${jwt}`);
      return new Response(body, { status: 200 });
    },
  });
  try {
    const facts = await storage.downloadToFile("private/view-once/source.mp4", target, { maxBytes: 100 });
    assert.deepEqual(facts, { size: body.length, sha256: hash(body) });
    assert.deepEqual(await readFile(target), body);
    assert.deepEqual(issued[0], { operation: "select", bucketId: "private-media", objectKey: "private/view-once/source.mp4", expiresInSeconds: 60 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects oversized downloads and removes partial files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-storage-test-"));
  const target = path.join(root, "source.mp4");
  const storage = createSupabaseViewOnceStorage({
    ...config(async () => jwt),
    fetchImpl: async () => new Response(Buffer.from("too large"), { status: 200 }),
  });
  try {
    await assert.rejects(storage.downloadToFile("private/view-once/source.mp4", target, { maxBytes: 2 }), { code: "storage_object_too_large" });
    await assert.rejects(readFile(target), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("uploads deterministic outputs without overwrite and verifies existing bytes on retry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-storage-test-"));
  const file = path.join(root, "rendition.mp4");
  const body = Buffer.from("synthetic rendition");
  await writeFile(file, body);
  const calls = [];
  const issued = [];
  const storage = createSupabaseViewOnceStorage({
    ...config(async claims => { issued.push(claims); return jwt; }),
    fetchImpl: async (_url, options) => {
      calls.push(options);
      if (options.method === "GET") return new Response(body, { status: 200 });
      throw new Error("Existing object should prevent a second upload.");
    },
  });
  try {
    const result = await storage.putFileIdempotent({
      key: "private/view-once-processed/session.mp4", filePath: file,
      contentType: "video/mp4", expectedSize: body.length, expectedSha256: hash(body),
    });
    assert.deepEqual(result, { existing: true });
    assert.equal(calls.length, 1);
    assert.equal(issued[0].operation, "select");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("inserts absent outputs with x-upsert disabled and scoped insert claims", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-storage-test-"));
  const file = path.join(root, "poster.jpg");
  const body = Buffer.from("synthetic poster");
  await writeFile(file, body);
  const calls = [];
  const issued = [];
  const storage = createSupabaseViewOnceStorage({
    ...config(async claims => { issued.push(claims); return jwt; }),
    fetchImpl: async (_url, options) => {
      calls.push(options);
      if (options.method === "GET") return new Response("missing", { status: 404 });
      for await (const chunk of options.body) calls.push(chunk);
      return new Response("created", { status: 200 });
    },
  });
  try {
    const result = await storage.putFileIdempotent({
      key: "private/view-once-posters/session.jpg", filePath: file,
      contentType: "image/jpeg", expectedSize: body.length, expectedSha256: hash(body),
    });
    assert.deepEqual(result, { existing: false });
    assert.equal(calls[1].headers["x-upsert"], "false");
    assert.equal(calls[1].headers["content-length"], String(body.length));
    assert.equal(issued[0].operation, "select");
    assert.equal(issued[1].operation, "insert");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("refuses mismatched deterministic objects instead of overwriting them", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-storage-test-"));
  const file = path.join(root, "rendition.mp4");
  await writeFile(file, Buffer.from("expected"));
  let uploaded = false;
  const storage = createSupabaseViewOnceStorage({
    ...config(async () => jwt),
    fetchImpl: async (_url, options) => {
      if (options.method === "GET") return new Response("different", { status: 200 });
      uploaded = true;
      return new Response("uploaded", { status: 200 });
    },
  });
  try {
    await assert.rejects(storage.putFileIdempotent({
      key: "private/view-once-processed/session.mp4", filePath: file,
      contentType: "video/mp4", expectedSize: 8, expectedSha256: hash(Buffer.from("expected")),
    }), { code: "storage_idempotency_conflict" });
    assert.equal(uploaded, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects traversal keys and invalid token provider results", async () => {
  const storage = createSupabaseViewOnceStorage({
    ...config(async () => "not-a-jwt"),
    fetchImpl: async () => new Response("unexpected", { status: 200 }),
  });
  await assert.rejects(storage.downloadToFile("../escape", "/tmp/never", { maxBytes: 10 }), { code: "worker_storage_key_invalid" });
  await assert.rejects(storage.downloadToFile("private/view-once/source.mp4", "/tmp/never", { maxBytes: 10 }), { code: "storage_token_invalid" });
});

test("trusted Storage credentials are applied after request-specific headers", async () => {
  const source = await readFile(new URL("../src/supabase-view-once-storage.js", import.meta.url), "utf8");
  const headersBlock = source.match(/headers:\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(headersBlock, "Storage request headers block must exist");
  const headers = headersBlock[1];
  assert.ok(headers.indexOf("...init.headers") < headers.indexOf("apikey: publishableKey"));
  assert.ok(headers.indexOf("apikey: publishableKey") < headers.indexOf("authorization:"));
});

test("cleanup adapter sends a lease-bound DELETE for one exact staging object", async () => {
  const jobId = "c5c4c27a-8b6a-4e6c-9a6e-8f2e2f6e8a21";
  const leaseToken = "bbd2c728-f3a1-44df-b22e-0a47d8a8b48f";
  const key = "staging/view-once/" + jobId;
  const issued = [];
  const requests = [];
  const storage = createSupabaseViewOnceStorage({
    ...config(async claims => { issued.push(claims); return jwt; }),
    fetchImpl: async (url, options) => { requests.push({url,options}); return new Response(null,{status:204}); },
  });
  const result = await storage.deleteStagingObject(key,{cleanupJobId:jobId,leaseToken});
  assert.deepEqual(result,{deleted:true,alreadyAbsent:false});
  assert.equal(requests[0].options.method,"DELETE");
  assert.equal(requests[0].url,"https://example.supabase.co/storage/v1/object/private-media/"+key);
  assert.equal(issued[0].operation,"delete");
  assert.equal(issued[0].cleanupJobId,jobId);
  assert.equal(issued[0].cleanupLeaseToken,leaseToken);
});

test("cleanup adapter treats absent objects as idempotent success", async () => {
  const jobId = "c5c4c27a-8b6a-4e6c-9a6e-8f2e2f6e8a21";
  const leaseToken = "bbd2c728-f3a1-44df-b22e-0a47d8a8b48f";
  const key = "staging/view-once/" + jobId;
  for (const [status,body] of [[404,""],[400,"Object not found"]]) {
    const storage = createSupabaseViewOnceStorage({
      ...config(async()=>jwt), fetchImpl:async()=>new Response(body,{status}),
    });
    const result = await storage.deleteStagingObject(key,{cleanupJobId:jobId,leaseToken});
    assert.equal(result.alreadyAbsent,true);
    assert.equal(result.deleted,false);
  }
});

test("cleanup adapter fails closed for non-staging keys, missing lease and Storage denial", async () => {
  const jobId = "c5c4c27a-8b6a-4e6c-9a6e-8f2e2f6e8a21";
  const leaseToken = "bbd2c728-f3a1-44df-b22e-0a47d8a8b48f";
  const key = "staging/view-once/" + jobId;
  let calls = 0;
  const storage = createSupabaseViewOnceStorage({
    ...config(async()=>jwt), fetchImpl:async()=>{calls++;return new Response("denied",{status:403});},
  });
  await assert.rejects(storage.deleteStagingObject("private/view-once/"+jobId,{cleanupJobId:jobId,leaseToken}),{code:"worker_cleanup_scope_invalid"});
  await assert.rejects(storage.deleteStagingObject(key,{cleanupJobId:jobId}),{code:"worker_cleanup_scope_invalid"});
  await assert.rejects(storage.deleteStagingObject(key,{cleanupJobId:jobId,leaseToken}),{code:"storage_http_403"});
  assert.equal(calls,1);
});

test("moderator preview opens only processed View Once keys and forwards one byte range", async () => {
  const issued = [];
  const requests = [];
  const body = Buffer.from("video-range");
  const storage = createSupabaseViewOnceStorage({
    ...config(async claims => { issued.push(claims); return jwt; }),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(body, {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": String(body.length),
          "content-range": `bytes 0-${body.length - 1}/100`,
          "accept-ranges": "bytes",
        },
      });
    },
  });
  const result = await storage.openRead("private/view-once-processed/review.mp4", { range: "bytes=0-10" });
  assert.equal(result.status, 206);
  assert.equal(result.contentType, "video/mp4");
  assert.equal(result.contentRange, `bytes 0-${body.length - 1}/100`);
  assert.deepEqual(issued[0], {
    operation: "select", bucketId: "private-media",
    objectKey: "private/view-once-processed/review.mp4", expiresInSeconds: 60,
  });
  assert.equal(requests[0].options.headers.range, "bytes=0-10");
  assert.deepEqual(await new Promise((resolve, reject) => {
    const chunks = [];
    result.body.on("data", chunk => chunks.push(chunk));
    result.body.on("end", () => resolve(Buffer.concat(chunks)));
    result.body.on("error", reject);
  }), body);
});

test("moderator preview rejects staging keys and malformed or multi-range requests", async () => {
  let calls = 0;
  const storage = createSupabaseViewOnceStorage({
    ...config(async () => jwt),
    fetchImpl: async () => { calls++; return new Response("unexpected", { status: 200 }); },
  });
  await assert.rejects(storage.openRead("staging/view-once/private.mp4"), { code: "moderation_preview_scope_denied" });
  await assert.rejects(storage.openRead("private/view-once-processed/review.mp4", { range: "bytes=0-1,4-5" }), { code: "moderation_preview_range_invalid" });
  await assert.rejects(storage.openRead("private/view-once-processed/review.mp4", { range: "not-a-range" }), { code: "moderation_preview_range_invalid" });
  await assert.rejects(storage.openRead("private/view-once-processed/review.mp4", { range: "bytes=-" }), { code: "moderation_preview_range_invalid" });
  assert.equal(calls, 0);
});
