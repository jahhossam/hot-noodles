import test from "node:test";
import assert from "node:assert/strict";
import { SupabaseStorageAdapter } from "../src/supabase-storage.js";

test("typed staging upload and ambiguous Storage move recover from the destination object", async () => {
  const objects = new Map();
  const bytes = Buffer.from("view-once-media-bytes");
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    const parts = url.pathname.split("/").filter(Boolean);
    const objectIndex = parts.findIndex(part => part === "object");
    const keyOffset = parts[objectIndex + 1] === "authenticated" ? 3 : 2;
    const key = parts.slice(objectIndex + keyOffset).map(decodeURIComponent).join("/");

    if (url.pathname.endsWith("/object/move")) {
      const { sourceKey, destinationKey } = JSON.parse(options.body);
      objects.set(destinationKey, objects.get(sourceKey));
      objects.delete(sourceKey);
      // Simulate the server completing the move but the response being lost.
      throw new Error("socket closed after server-side move");
    }
    if (method === "POST") {
      objects.set(key, { bytes: Buffer.from(options.body), contentType: options.headers["Content-Type"] });
      return new Response("", { status: 200 });
    }
    if (method === "HEAD") {
      const object = objects.get(key);
      if (!object) return new Response("", { status: 400 });
      return new Response(null, {
        status: 200,
        headers: {
          "content-length": String(object.bytes.length),
          "content-type": object.contentType,
        },
      });
    }
    if (method === "GET") {
      const object = objects.get(key);
      if (!object) return new Response("", { status: 404 });
      const match = /bytes=(\d+)-(\d+)/.exec(options.headers.Range || "");
      if (!match) return new Response(object.bytes, { status: 200 });
      const start = Number(match[1]);
      const end = Number(match[2]);
      return new Response(object.bytes.subarray(start, end + 1), { status: 206 });
    }
    if (method === "DELETE") {
      objects.delete(key);
      return new Response("", { status: 200 });
    }
    throw new Error("Unexpected fake Storage request: " + method + " " + url.pathname);
  };

  const storage = new SupabaseStorageAdapter({
    supabaseUrl: "https://storage.example.test",
    secretKey: "test-secret",
    bucket: "private-media",
    fetchImpl,
  });
  const sourceKey = "staging/view-once/test.mp4";
  const destinationKey = "private/view-once/test.mp4";
  const staged = await storage.writeStagingObject(sourceKey, bytes, 1024, "video/mp4");
  assert.equal(staged.size, bytes.length);

  const promoted = await storage.promoteStagingObject(sourceKey, destinationKey, bytes.length);
  assert.equal(promoted.size, bytes.length);
  assert.equal(promoted.contentType, "video/mp4");
  assert.deepEqual(await storage.readRange(destinationKey, 0, bytes.length - 1), bytes);
  const facts = await storage.hashStagingObject(destinationKey, 1024);
  assert.deepEqual(facts, {
    size: bytes.length,
    sha256: (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex"),
  });
  await assert.rejects(() => storage.hashStagingObject(destinationKey, 2), /exceeds the configured limit/);
  assert.equal(await storage.getObjectMetadata(sourceKey), null);
});

test("Supabase Storage deletion is idempotent when an object is already absent", async () => {
  const storage = new SupabaseStorageAdapter({
    supabaseUrl: "https://storage.example.test",
    secretKey: "test-secret",
    bucket: "private-media",
    fetchImpl: async () => new Response("Object not found", { status: 400 }),
  });
  await assert.doesNotReject(() => storage.deleteObject("staging/view-once/already-moved.mp4"));
});
