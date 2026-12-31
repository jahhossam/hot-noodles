import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDockerSandboxSpawn } from "../src/creator-library-docker-sandbox.js";

const tag = "hot-noodles-creator-library-sandbox:ci";
const image = execFileSync("/usr/bin/docker", ["image", "inspect", "--format", "{{.Id}}", tag], {
  encoding: "utf8",
}).trim();
const directory = await mkdtemp(join(tmpdir(), "creator-library-docker-smoke-"));
try {
  await writeFile(join(directory, "source.bin"), "synthetic sandbox fixture");
  const sandboxSpawn = createDockerSandboxSpawn({ image });
  const python = [
    "import errno, socket",
    "connection = socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
    "connection.settimeout(2)",
    "try:",
    "    connection.connect(('1.1.1.1', 53))",
    "except OSError as error:",
    "    raise SystemExit(0 if error.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH) else 2)",
    "raise SystemExit(1)",
  ].join("\n");
  const child = sandboxSpawn("python3", ["-c", python], { cwd: directory });
  let stderr = "";
  const exitCode = await new Promise((resolve, reject) => {
    child.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Docker sandbox smoke test timed out."));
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
  if (exitCode !== 0) throw new Error("Docker sandbox did not deny outbound network access (" + exitCode + "): " + stderr);
  process.stdout.write("Docker media sandbox network-denial smoke test passed.\n");
} finally {
  await rm(directory, { recursive: true, force: true });
}
