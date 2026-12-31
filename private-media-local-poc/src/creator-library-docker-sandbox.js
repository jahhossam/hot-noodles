import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, relative, sep } from "node:path";
import { statSync } from "node:fs";

function imageRef(value) {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value)) {
    throw new TypeError("An immutable Docker image ID is required for media sandboxing.");
  }
  return value;
}

export function createDockerSandboxSpawn({
  image,
  dockerPath = "/usr/bin/docker",
  clamAvDatabasePath = "/var/lib/clamav",
  spawnProcess = spawn,
  uid = typeof process.getuid === "function" ? process.getuid() : 0,
  gid = typeof process.getgid === "function" ? process.getgid() : 0,
} = {}) {
  const pinnedImage = imageRef(image);
  if (!isAbsolute(dockerPath) || !isAbsolute(clamAvDatabasePath) ||
      !Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid < 0 ||
      typeof spawnProcess !== "function") {
    throw new TypeError("Docker sandbox requires absolute paths and a dedicated non-root worker identity.");
  }
  if (!statSync(clamAvDatabasePath).isDirectory()) {
    throw new TypeError("ClamAV signature database directory is unavailable.");
  }

  return function sandboxedSpawn(binary, args, options = {}) {
    const cwd = options.cwd;
    if (typeof cwd !== "string" || !isAbsolute(cwd) || !Array.isArray(args)) {
      throw new TypeError("A per-job absolute working directory is required for sandboxed media tools.");
    }
    const sourcePath = join(cwd, "source.bin");\n    if (!statSync(sourcePath).isFile()) throw new TypeError("Verified source file is missing from the job directory.");\n    const mapPath = value => {
      if (typeof value !== "string" || !isAbsolute(value)) return value;
      if (value === sourcePath) return "/work/source.bin";\n      const rel = relative(cwd, value);
      if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) {
        return rel === "" ? "/work" : "/work/" + rel.split(sep).join("/");
      }
      return value;
    };
    const executable = binary.startsWith("/") ? binary : "/usr/bin/" + binary;
    if (!executable.startsWith("/usr/bin/") && !executable.startsWith("/usr/local/bin/")) {
      throw new TypeError("Sandbox executable must be inside the approved tool directories.");
    }
    const containerName = "creator-library-" + randomUUID();
    const dockerArgs = [
      "run", "--rm", "--name", containerName,
      "--network=none",
      "--read-only",
      "--memory=2g", "--memory-swap=2g", "--cpus=2",
      "--pids-limit=32",
      "--ulimit", "cpu=300:300",
      "--ulimit", "fsize=251658240:251658240",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user", uid + ":" + gid,
      "--tmpfs", "/tmp:rw,noexec,nosuid,size=32m",
      "--mount", "type=bind,src=" + cwd + ",dst=/work,rw",\n      "--mount", "type=bind,src=" + sourcePath + ",dst=/work/source.bin,readonly",
      "--mount", "type=bind,src=" + clamAvDatabasePath + ",dst=/var/lib/clamav,readonly",
      "--workdir", "/work",
      "--env", "PATH=/usr/bin:/bin",
      "--env", "LANG=C",
      "--env", "LC_ALL=C",
      "--entrypoint", executable,
      pinnedImage,
      ...args.map(mapPath),
    ];
    const child = spawnProcess(dockerPath, dockerArgs, {
      ...options,
      cwd: undefined,
      env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    });
    const originalKill = child.kill.bind(child);
    child.kill = signal => {
      spawnProcess(dockerPath, ["kill", containerName], { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } })
        .once("error", () => {});
      return originalKill(signal);
    };
    return child;
  };
}
