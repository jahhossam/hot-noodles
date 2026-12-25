import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { processViewOnce } from "../scripts/process-view-once-fixture.mjs";
import { validateViewOnceRendition } from "../scripts/validate-view-once-rendition.mjs";

const fixtureDirectory = path.resolve(".generated-media-fixtures");

test("View Once processing probes, transcodes, decodes and creates a verified poster", async () => {
  const output = await mkdtemp(path.join(os.tmpdir(), "hn-view-once-"));
  try {
    const result = await processViewOnce(path.join(fixtureDirectory, "portrait-720p-audio.mp4"), output);
    assert.equal(result.status, "technical_validation_passed");
    assert.equal(result.output.codec, "h264");
    assert.equal(result.output.pixelFormat, "yuv420p");
    assert.ok(result.output.duration > 0 && result.output.duration <= 10);
    assert.ok(result.output.bytes > 0);
    assert.match(result.output.sha256, /^[a-f0-9]{64}$/);
    assert.ok(result.poster.bytes > 0);
    assert.match(result.poster.sha256, /^[a-f0-9]{64}$/);
    assert.equal(result.moderation, "not_performed");
    const independent = await validateViewOnceRendition(result.output.path, result.poster.path);
    assert.equal(independent.profile, "hn-view-once-v1");
    assert.equal(independent.videoCodec, "h264");
    assert.equal(independent.pixelFormat, "yuv420p");
    assert.equal(independent.posterCodec, "mjpeg");
    assert.equal(independent.durationMs, Math.round(result.output.duration * 1000));
    assert.equal(independent.fullDecodePassed, true);
    assert.equal(independent.moderationPerformed, false);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test("View Once processing rejects media longer than ten seconds based on FFprobe", async () => {
  const output = await mkdtemp(path.join(os.tmpdir(), "hn-view-once-"));
  try {
    await assert.rejects(
      processViewOnce(path.join(fixtureDirectory, "landscape-720p-audio.mp4"), output),
      /actual probed View Once duration.*10 seconds/i,
    );
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test("View Once processing rejects invalid container bytes", async () => {
  const output = await mkdtemp(path.join(os.tmpdir(), "hn-view-once-"));
  try {
    await assert.rejects(
      processViewOnce(path.join(fixtureDirectory, "invalid-container.mp4"), output),
    );
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
