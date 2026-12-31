import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDockerSandboxSpawn } from "../src/creator-library-docker-sandbox.js";

const tag = "hot-noodles-creator-library-sandbox:ci";
const image = execFileSync("/usr/bin/docker", ["image", "inspect", "--format", "{{.Id}}", tag], {
  encoding: "utf8",
}).trim();
const directory = await mkdtemp(join(tmpdir(), "creator-library-docker-smoke-"));
const sourcePath = join(directory, "source.bin");
const outputPath = join(directory, "normalized.mp4");

function runSandbox(sandboxSpawn, binary, args) {
  return new Promise((resolve, reject) => {
    const child = sandboxSpawn(binary, args, {
      cwd: directory,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Docker media-tool smoke test timed out."));
    }, 30_000);
    child.stdout.on("data", chunk => {
      if (stdout.length + chunk.length > 64 * 1024) {
        child.kill("SIGKILL");
        clearTimeout(timer);
        reject(new Error("Docker media-tool smoke test exceeded its output limit."));
      } else stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", chunk => {
      if (stderr.length < 16 * 1024) stderr += chunk.toString("utf8").slice(0, 16 * 1024 - stderr.length);
    });
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(binary + " failed inside Docker (" + code + "): " + stderr));
    });
  });
}

try {
  // Generate a tiny, synthetic MP4 outside the sandbox; all parsing/transcoding below
  // must happen inside the same restricted Docker execution path used by the worker.
  execFileSync("/usr/bin/ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=black:s=320x240:d=1",
    "-frames:v", "30", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", "-f", "mp4", "-y", sourcePath,
  ]);
  const sandboxSpawn = createDockerSandboxSpawn({ image });
  const probedDuration = await runSandbox(sandboxSpawn, "ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", sourcePath,
  ]);
  if (!(Number(probedDuration.trim()) > 0)) {
    throw new Error("FFprobe did not read the synthetic MP4 inside the sandbox.");
  }

  await runSandbox(sandboxSpawn, "ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    "-i", sourcePath, "-map", "0:v:0", "-an",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    "-y", outputPath,
  ]);
  const output = await stat(outputPath);
  if (!output.isFile() || output.size < 1) {
    throw new Error("FFmpeg did not produce an output file in the writable per-job directory.");
  }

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
  await runSandbox(sandboxSpawn, "python3", ["-c", python]);
  process.stdout.write("Docker sandbox FFprobe/FFmpeg, network, non-root and read-only filesystem checks passed.\n");
} finally {
  await rm(directory, { recursive: true, force: true });
}
