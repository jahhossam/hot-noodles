import { spawn } from "node:child_process";
import { isAbsolute, relative, sep } from "node:path";

/**
 * Runs hostile media tools inside a fail-closed bubblewrap namespace.
 * Only the toolchain, ClamAV signatures and one job directory are visible.
 * Network and inherited environment are removed. prlimit bounds CPU, address
 * space, process count and individual output-file size.
 */
export function createBubblewrapSandboxSpawn({
  bubblewrapPath = "/usr/bin/bwrap",
  prlimitPath = "/usr/bin/prlimit",
  spawnProcess = spawn,
} = {}) {
  if (!isAbsolute(bubblewrapPath) || !isAbsolute(prlimitPath) || typeof spawnProcess !== "function") {
    throw new TypeError("Absolute bubblewrap and prlimit paths are required.");
  }

  return function sandboxedSpawn(binary, args, options = {}) {
    const cwd = options.cwd;
    if (typeof cwd !== "string" || !isAbsolute(cwd) || !Array.isArray(args)) {
      throw new TypeError("A per-job absolute working directory is required for sandboxed media tools.");
    }
    const mapPath = value => {
      if (typeof value !== "string" || !isAbsolute(value)) return value;
      const rel = relative(cwd, value);
      if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) {
        return rel === "" ? "/work" : "/work/" + rel.split(sep).join("/");
      }
      return value;
    };
    const mappedArgs = args.map(mapPath);
    const mounts = [
      "--dir", "/usr", "--ro-bind", "/usr", "/usr",
      "--dir", "/lib", "--ro-bind", "/lib", "/lib",
      "--dir", "/lib64", "--ro-bind", "/lib64", "/lib64",
      "--dir", "/etc",
      "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
      "--ro-bind", "/etc/passwd", "/etc/passwd",
      "--ro-bind", "/etc/group", "/etc/group",
      "--dir", "/var", "--dir", "/var/lib",
      "--ro-bind", "/var/lib/clamav", "/var/lib/clamav",
      "--symlink", "usr/bin", "/bin",
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
      "--dir", "/work", "--bind", cwd, "/work", "--chdir", "/work",
      "--clearenv", "--setenv", "PATH", "/usr/bin:/bin",
      "--setenv", "LANG", "C", "--setenv", "LC_ALL", "C",
      "--setenv", "HOME", "/tmp",
    ];
    const sandboxArgs = [
      "--cpu=300:300",
      "--as=2147483648:2147483648",
      "--nproc=32:32",
      "--fsize=251658240:251658240",
      "--",
      bubblewrapPath,
      "--die-with-parent", "--new-session", "--unshare-all",
      ...mounts,
      "--", binary, ...mappedArgs,
    ];
    return spawnProcess(prlimitPath, sandboxArgs, {
      ...options,
      cwd: undefined,
      env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    });
  };
}
