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
    "import errno, os, socket",
    "if os.getuid() == 0:",
    "    raise SystemExit('sandbox unexpectedly runs as root')",
    "connection = socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
    "connection.settimeout(2)",
    "try:",
    "    connection.connect(('1.1.1.1', 53))",
    "except OSError as error:",
    "    if error.errno not in (errno.ENETUNREACH, errno.EHOSTUNREACH):",
    "        raise SystemExit('unexpected network error: ' + repr(error))",
    "else:",
    "    raise SystemExit('sandbox unexpectedly reached the external network')",
    "try:",
    "    open('/work/source.bin', 'wb').write(b'changed')",
    "except OSError as error:",
    "    if error.errno != errno.EROFS:",
    "        raise SystemExit('source mount was not read-only: ' + repr(error))",
    "else:",
    "    raise SystemExit('sandbox modified the verified source file')",
    "try:",
    "    open('/etc/hot-noodles-sandbox-smoke', 'wb').write(b'changed')",
    "except OSError as error:",
    "    if error.errno != errno.EROFS:",
    "        raise SystemExit('root filesystem was not read-only: ' + repr(error))",
    "else:",
    "    raise SystemExit('sandbox root filesystem unexpectedly allowed writes')",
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
  if (exitCode !== 0) throw new Error("Docker sandbox isolation smoke test failed (" + exitCode + "): " + stderr);
  process.stdout.write("Docker media sandbox network, identity and read-only filesystem smoke tests passed.\n");
} finally {
  await rm(directory, { recursive: true, force: true });
}
