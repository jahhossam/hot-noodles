import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCreatorLibraryVideoProcessor } from "../src/creator-library-video-processor.js";

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "creator-library-processor-test-"));
  const sourcePath = join(directory, "source.mp4");
  const generated = spawnSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
    "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", "-movflags", "+faststart", "-y", sourcePath,
  ], { encoding: "utf8", timeout: 30_000 });
  if (generated.error || generated.status !== 0) throw generated.error || new Error(generated.stderr);
  const bytes = readFileSync(sourcePath);
  return {
    directory, sourcePath, bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

test("probes, transcodes, verifies and generates a private Creator Library MP4 and poster", async () => {
  const source = fixture();
  let work;
  try {
    const processor = createCreatorLibraryVideoProcessor({
      downloadSource: async ({ destinationPath }) => copyFile(source.sourcePath, destinationPath),
      scanSource: async () => ({ clean: true }),
      workspaceRoot: source.directory,
    });
    work = await processor.process({
      input: {
        expectedSizeBytes: source.bytes.length,
        expectedSha256: source.sha256,
      },
      signal: new AbortController().signal,
      ensureLease() {},
      jobId: "33333333-3333-4333-8333-333333333333",
      leaseToken: "44444444-4444-4444-8444-444444444444",
    });
    assert.equal(work.title, "Untitled video");
    assert.ok(work.durationSeconds > 1.5 && work.durationSeconds <= 2.1);
    assert.ok(work.video.sizeBytes > 0 && work.video.sizeBytes <= 220 * 1024 * 1024);
    assert.ok(work.poster.sizeBytes > 0 && work.poster.sizeBytes <= 2 * 1024 * 1024);
    assert.equal(statSync(work.video.filePath).size, work.video.sizeBytes);
    assert.equal(statSync(work.poster.filePath).size, work.poster.sizeBytes);
    assert.equal(createHash("sha256").update(readFileSync(work.video.filePath)).digest("hex"), work.video.sha256);
    assert.equal(createHash("sha256").update(readFileSync(work.poster.filePath)).digest("hex"), work.poster.sha256);
  } finally {
    if (typeof work?.cleanup === "function") await work.cleanup();
    source.cleanup();
  }
});

test("rejects an invalid processing profile before producing any final outputs", async () => {
  const source = fixture();
  try {
    const processor = createCreatorLibraryVideoProcessor({
      downloadSource: async ({ destinationPath }) => copyFile(source.sourcePath, destinationPath),
      scanSource: async () => ({ clean: true }),
      maxDurationSeconds: 1,
      workspaceRoot: source.directory,
    });
    await assert.rejects(processor.process({
      input: { expectedSizeBytes: source.bytes.length, expectedSha256: source.sha256 },
      signal: new AbortController().signal,
      ensureLease() {},
      jobId: "33333333-3333-4333-8333-333333333333",
      leaseToken: "44444444-4444-4444-8444-444444444444",
    }), { code: "media_duration_limit_rejected" });
  } finally {
    source.cleanup();
  }
});
