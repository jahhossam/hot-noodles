import test from "node:test";
import assert from "node:assert/strict";
import worker from "../hot-noodles-same-origin-worker.js";

test("API proxy preserves browser Origin, Range and Set-Cookie playback response", async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async request => {
    captured = request;
    return new Response("video-bytes", {
      status: 206,
      headers: {
        "Content-Range": "bytes 0-10/100",
        "Accept-Ranges": "bytes",
        "Set-Cookie": "cl_playback=opaque; Path=/api/playback; HttpOnly; Secure; SameSite=Lax",
      },
    });
  };
  try {
    const request = new Request("https://hot-noodles-test.workers.dev/api/creators/c/library/assets/a/playback", {
      headers: { Origin: "https://hot-noodles-test.workers.dev", Range: "bytes=0-10" },
    });
    const response = await worker.fetch(request, { GATEWAY_ORIGIN: "https://gateway.example.com" });
    assert.equal(captured.url, "https://gateway.example.com/api/creators/c/library/assets/a/playback");
    assert.equal(captured.headers.get("Origin"), "https://hot-noodles-test.workers.dev");
    assert.equal(captured.headers.get("Range"), "bytes=0-10");
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("Content-Range"), "bytes 0-10/100");
    assert.match(response.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Lax/);
    assert.equal(await response.text(), "video-bytes");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("root app request is mapped to the existing GitHub Pages project", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async request => {
    requestedUrl = request.url;
    return new Response("index", { status: 200 });
  };
  try {
    const response = await worker.fetch(new Request("https://hot-noodles-test.workers.dev/"), {
      GATEWAY_ORIGIN: "https://gateway.example.com",
    });
    assert.equal(requestedUrl, "https://jahhossam.github.io/hot-noodles/");
    assert.equal(await response.text(), "index");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("API proxy fails closed when gateway origin is not configured", async () => {
  const response = await worker.fetch(
    new Request("https://hot-noodles-test.workers.dev/api/health"),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "Gateway is not configured.");
});
