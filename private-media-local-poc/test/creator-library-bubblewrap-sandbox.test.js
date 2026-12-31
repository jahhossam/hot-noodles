import test from "node:test";
import assert from "node:assert/strict";
import { createBubblewrapSandboxSpawn } from "../src/creator-library-bubblewrap-sandbox.js";

test("sandbox removes network, mounts only the job directory and applies process limits", () => {
  let captured;
  const fakeSpawn = (binary, args, options) => {
    captured = { binary, args, options };
    return {};
  };
  const sandboxSpawn = createBubblewrapSandboxSpawn({ spawnProcess: fakeSpawn });
  sandboxSpawn("ffprobe", ["-v", "error", "/tmp/job-123/source.bin"], {
    cwd: "/tmp/job-123",
    env: { SECRET: "must-not-pass" },
  });

  assert.equal(captured.binary, "/usr/bin/prlimit");
  assert.deepEqual(captured.args.slice(0, 5), [
    "--cpu=300:300", "--as=2147483648:2147483648",
    "--nproc=32:32", "--fsize=251658240:251658240", "--",
  ]);
  assert.ok(captured.args.includes("--unshare-all"));
  assert.ok(captured.args.includes("--die-with-parent"));
  assert.ok(captured.args.includes("--bind"));
  assert.ok(captured.args.includes("/tmp/job-123"));
  assert.ok(captured.args.includes("/work/source.bin"));
  assert.equal(captured.options.cwd, undefined);
  assert.deepEqual(captured.options.env, { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" });
});

test("sandbox refuses commands without a dedicated absolute job directory", () => {
  const sandboxSpawn = createBubblewrapSandboxSpawn({ spawnProcess: () => ({}) });
  assert.throws(() => sandboxSpawn("ffmpeg", [], {}), /per-job absolute working directory/);
  assert.throws(() => createBubblewrapSandboxSpawn({ bubblewrapPath: "bwrap" }), /Absolute bubblewrap/);
});
