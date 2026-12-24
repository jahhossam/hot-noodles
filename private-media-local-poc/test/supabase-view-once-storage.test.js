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

test("caller headers cannot override the publishable API key or scoped worker JWT", async () => {
  const storage = createSupabaseViewOnceStorage({
    ...config(async () => jwt),
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.apikey, "sb_publishable_test");
      assert.equal(options.headers.authorization, `Bearer ${jwt}`);
      return new Response("ok", { status: 200 });
    },
  });
  const root = await mkdtemp(path.join(os.tmpdir(), "hn-storage-test-"));
  const target = path.join(root, "source.mp4");
  try {
    await storage.downloadToFile("private/view-once/source.mp4", target, {
      maxBytes: 100,
      headers: { apikey: "attacker-key", authorization: "Bearer attacker-token" },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
