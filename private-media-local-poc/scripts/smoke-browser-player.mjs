import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const root = new URL("../", import.meta.url).pathname;
const port = Number(process.env.BROWSER_SMOKE_PORT || 4197);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["src/server.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), MEDIA_FIXTURE_DIR: new URL("../.normalized-media-fixtures", import.meta.url).pathname },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverOutput = "";
server.stdout.on("data", chunk => { serverOutput += chunk.toString(); });
server.stderr.on("data", chunk => { serverOutput += chunk.toString(); });
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Local server exited early: ${serverOutput}`);
    try {
      const response = await fetch(base + "/health");
      if (response.ok) { ready = true; break; }
    } catch {}
    await delay(100);
  }
  assert.equal(ready, true, `Local server did not become ready: ${serverOutput}`);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const mediaResponses = [];
  const mediaRequests = [];
  page.on("request", request => {
    if (request.url().includes("/media/library/")) mediaRequests.push({ range: request.headers()["range"] || null });
  });
  page.on("response", response => {
    if (response.url().includes("/media/library/")) mediaResponses.push({ status: response.status(), headers: response.headers() });
  });
  await page.goto(base + "/__local/player?actor=member-1", { waitUntil: "domcontentloaded" });
  await page.locator("video").waitFor();
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("HttpOnly cookie"), null, { timeout: 10000 });
  const browserCookies = await context.cookies();
  const playbackCookie = browserCookies.find(cookie => cookie.name === "hn_playback");
  assert.ok(playbackCookie, "Expected browser to store the playback cookie.");
  assert.equal(playbackCookie.httpOnly, true);
  assert.equal(playbackCookie.sameSite, "Lax");
  assert.match(playbackCookie.path, /^\/media\/library\/library-video-a\/sessions\//);
  try {
    await page.waitForFunction(() => {
      const video = document.querySelector("video");
      return video && video.readyState >= HTMLMediaElement.HAVE_METADATA && video.duration > 0;
    }, null, { timeout: 15000 });
  } catch (error) {
    const diagnostics = await page.evaluate(() => {
      const video = document.querySelector("video");
      return {
        status: document.querySelector("#status")?.textContent || null,
        video: video ? {
          readyState: video.readyState,
          networkState: video.networkState,
          errorCode: video.error?.code || null,
          errorMessage: video.error?.message || null,
          currentSrc: video.currentSrc,
          duration: video.duration,
        } : null,
        documentCookie: document.cookie,
      };
    });
    throw new Error("Native media did not reach HAVE_METADATA: " + JSON.stringify({
      diagnostics, mediaRequests, mediaResponses, cause: error.message,
    }));
  }
  const initial = await page.locator("video").evaluate(video => ({
    duration: video.duration,
    width: video.videoWidth,
    height: video.videoHeight,
    source: video.currentSrc,
    controls: video.controls,
    playsInline: video.playsInline,
  }));
  assert.equal(initial.width, 1280);
  assert.equal(initial.height, 720);
  assert.equal(initial.controls, true);
  assert.equal(initial.playsInline, true);
  assert.match(initial.source, /\/media\/library\/library-video-a\/sessions\//);
  await page.locator("video").evaluate(async video => {
    video.muted = true;
    await video.play();
  });
  await page.waitForFunction(() => document.querySelector("video").currentTime > 0.25, null, { timeout: 10000 });
  await page.locator("video").evaluate(video => { video.pause(); video.currentTime = Math.min(6, video.duration - 1); });
  await page.waitForFunction(() => {
    const video = document.querySelector("video");
    const target = Math.min(6, video.duration - 1);
    return !video.seeking && Math.abs(video.currentTime - target) < 0.25;
  }, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  assert.ok(mediaResponses.some(item => item.status === 200 || item.status === 206), "Expected a native media GET.");
  assert.ok(mediaResponses.some(item => item.status === 206), "Expected a native byte-range response.");
  assert.ok(mediaRequests.some(item => item.range), "Expected Chromium to send a native Range request.");
  const jsVisibleCookie = await page.evaluate(() => document.cookie);
  assert.equal(jsVisibleCookie.includes("hn_playback"), false, "Playback cookie must not be visible to page JavaScript.");
  for (const item of mediaResponses) {
    assert.match(item.headers["cache-control"] || "", /private, no-store/i);
    assert.match(item.headers["content-type"] || "", /video\/mp4/i);
  }
  const statusText = await page.locator("#status").textContent();
  assert.match(statusText, /HttpOnly cookie/);

  const viewOnceClaim = await page.evaluate(async () => {
    const response = await fetch("/api/view-once/clip-a/claim", {
      method: "POST", headers: { "X-Demo-User": "member-1" },
    });
    return { status: response.status, body: await response.json() };
  });
  assert.equal(viewOnceClaim.status, 201, "View Once claim should issue scoped cookies");
  const viewOnceCookies = await context.cookies();
  const apiViewOnceCookie = viewOnceCookies.find(cookie => cookie.name === "hn_view_once_api");
  const mediaViewOnceCookie = viewOnceCookies.find(cookie => cookie.name === "hn_view_once_media");
  assert.ok(apiViewOnceCookie, "Expected browser to store the API-scoped View Once cookie");
  assert.ok(mediaViewOnceCookie, "Expected browser to store the media-scoped View Once cookie");
  assert.equal(apiViewOnceCookie.httpOnly, true);
  assert.equal(mediaViewOnceCookie.httpOnly, true);
  assert.equal(apiViewOnceCookie.path, "/api/view-once/clip-a");
  assert.equal(mediaViewOnceCookie.path, "/media/view-once/clip-a");

  const viewOnceStart = await page.evaluate(async () => {
    const response = await fetch("/api/view-once/clip-a/start", {
      method: "POST", headers: { "X-Demo-User": "member-1" },
    });
    return { status: response.status, body: await response.json() };
  });
  assert.equal(viewOnceStart.status, 200, "API-scoped cookie must be sent to the play-start route");

  const viewOnceRange = await page.evaluate(async () => {
    const response = await fetch("/media/view-once/clip-a", { headers: { Range: "bytes=0-15" } });
    return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
  });
  assert.equal(viewOnceRange.status, 206, "Media-scoped cookie must authorize byte-range delivery");
  assert.equal(viewOnceRange.bytes, 16);
  const viewOnceJsCookie = await page.evaluate(() => document.cookie);
  assert.equal(viewOnceJsCookie.includes("hn_view_once_api"), false);
  assert.equal(viewOnceJsCookie.includes("hn_view_once_media"), false);

  const viewOnceRelease = await page.evaluate(async leaseId => {
    const response = await fetch("/api/view-once/clip-a/claim?leaseId=" + encodeURIComponent(leaseId), {
      method: "DELETE", headers: { "X-Demo-User": "member-1" },
    });
    return response.status;
  }, viewOnceClaim.body.claimId);
  assert.equal(viewOnceRelease, 200);
  const remainingViewOnceCookies = await context.cookies();
  assert.equal(remainingViewOnceCookies.some(cookie => cookie.name.startsWith("hn_view_once_")), false);

  console.log(JSON.stringify({ result: "PASS", browser: "Google Chrome (Chromium engine)", viewport: "390x844", media: initial, cookie: { httpOnly: playbackCookie.httpOnly, sameSite: playbackCookie.sameSite, path: playbackCookie.path }, viewOnceCookies: { apiPath: apiViewOnceCookie.path, mediaPath: mediaViewOnceCookie.path, bothHttpOnly: apiViewOnceCookie.httpOnly && mediaViewOnceCookie.httpOnly }, viewOnceRange: viewOnceRange.status, mediaRequests, mediaResponses: mediaResponses.map(({status,headers}) => ({status,contentType:headers["content-type"],cacheControl:headers["cache-control"]})) }, null, 2));
  await context.close();
} catch (error) {
  console.error(error);
  console.error(serverOutput);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  server.kill("SIGTERM");
  await Promise.race([new Promise(resolve => server.once("exit", resolve)), delay(2000)]);
}
