import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDockerSandboxSpawn } from "../src/creator-library-docker-sandbox.js";

test("Docker sandbox denies networking and applies container resource and filesystem limits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creator-library-docker-test-"));
  const clamDb = join(directory, "clamdb");
  await mkdir(clamDb);
  const sourcePath = join(directory, "source.bin");
  await writeFile(sourcePath, "verified source");
  let captured;
  const fakeChild = { kill() {}, once() { return this; } };
  const fakeSpawn = (binary, args, options) => {
    captured = { binary, args, options };
    return fakeChild;
  };
  try {
    const sandboxSpawn = createDockerSandboxSpawn({
      image: "sha256:" + "a".repeat(64),
      clamAvDatabasePath: clamDb,
      uid: 1234,
      gid: 1234,
      spawnProcess: fakeSpawn,
    });
    sandboxSpawn("ffprobe", ["-v", "error", sourcePath], {
      cwd: directory,
      env: { SECRET: "must-not-pass" },
    });

    assert.equal(captured.binary, "/usr/bin/docker");
    assert.ok(captured.args.includes("--network=none"));
    assert.ok(captured.args.includes("--read-only"));
    assert.ok(captured.args.includes("--memory=2g"));
    assert.ok(captured.args.includes("--memory-swap=2g"));
    assert.ok(captured.args.includes("--cpus=2"));
    assert.ok(captured.args.includes("--pids-limit=32"));
    assert.ok(captured.args.includes("--cap-drop=ALL"));
    assert.ok(captured.args.includes("--security-opt=no-new-privileges"));
    assert.ok(captured.args.includes("1234:1234"));
    assert.ok(captured.args.includes("sha256:" + "a".repeat(64)));
    assert.ok(captured.args.includes("/work/source.bin"));
    assert.ok(captured.args.some(value => value.includes("dst=/work/source.bin,readonly")));
    assert.deepEqual(captured.options.env, { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" });
    assert.equal(captured.options.cwd, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Docker sandbox refuses mutable image tags and root execution", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creator-library-docker-test-"));
  const clamDb = join(directory, "clamdb");
  await mkdir(clamDb);
  try {
    assert.throws(() => createDockerSandboxSpawn({
      image: "latest", clamAvDatabasePath: clamDb, uid: 1234, gid: 1234,
    }), /immutable Docker image ID/);
    assert.throws(() => createDockerSandboxSpawn({
      image: "sha256:" + "b".repeat(64), clamAvDatabasePath: clamDb, uid: 0, gid: 0,
    }), /dedicated non-root worker identity/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
