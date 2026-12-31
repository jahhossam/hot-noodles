import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBubblewrapSandboxSpawn } from "../src/creator-library-bubblewrap-sandbox.js";

const directory = await mkdtemp(join(tmpdir(), "creator-library-sandbox-smoke-"));
try {
  const sandboxSpawn = createBubblewrapSandboxSpawn();
  const source = [
    "import errno, socket",
    "try:",
    "    socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
    "except OSError as error:",
    "    raise SystemExit(0 if error.errno == errno.EPERM else 2)",
    "raise SystemExit(1)",
  ].join("\n");
  const child = sandboxSpawn("python3", ["-c", source], { cwd: directory });
  let stderr = "";\n  const exitCode = await new Promise((resolve, reject) => {
    child.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); });\n    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Sandbox smoke test timed out."));
    }, 15_000);
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", code => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  if (exitCode !== 0) throw new Error("Sandbox smoke failed (" + exitCode + "): " + stderr);
  process.stdout.write("Bubblewrap namespace and seccomp network-denial smoke test passed.\n");
} finally {
  await rm(directory, { recursive: true, force: true });
}
