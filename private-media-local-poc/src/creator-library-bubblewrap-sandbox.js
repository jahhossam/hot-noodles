import { spawn } from "node:child_process";
import { isAbsolute, relative, sep } from "node:path";

const NETWORK_SYSCALLS = {
  x64: [41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 288, 299, 307, 425],
  arm64: [198, 199, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 242, 243, 269, 425],
  ia32: [102, 359, 368, 370,  socketcall: 102],
};

function networkSyscallFilter(architecture = process.arch) {
  const blocked = NETWORK_SYSCALLS[architecture];
  if (!blocked) throw new Error("No reviewed network syscall filter exists for this CPU architecture.");
  const instructions = [[0x20, 0, 0, 0]]; // load seccomp_data.nr
  for (const syscall of blocked) {
    instructions.push([0x15, 0, 1, syscall]); // if equal, execute EPERM return
    instructions.push([0x06, 0, 0, 0x00050001]); // SECCOMP_RET_ERRNO | EPERM
  }
  instructions.push([0x06, 0, 0, 0x7fff0000]); // SECCOMP_RET_ALLOW
  const bytes = Buffer.alloc(instructions.length * 8);
  instructions.forEach(([code, jt, jf, k], index) => {
    const offset = index * 8;
    bytes.writeUInt16LE(code, offset);
    bytes.writeUInt8(jt, offset + 2);
    bytes.writeUInt8(jf, offset + 3);
    bytes.writeUInt32LE(k, offset + 4);
  });
  return bytes;
}

/**
 * Runs hostile media tools in a restricted Bubblewrap namespace.
 * Only the toolchain, ClamAV signatures and one job directory are mounted.
 * A seccomp filter denies network-related syscalls (including io_uring_setup).
 * prlimit bounds CPU, address space, process count and individual file size.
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
      "--die-with-parent", "--new-session",
      "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
      "--seccomp", "3",
      ...mounts,
      "--", binary, ...mappedArgs,
    ];
    const child = spawnProcess(prlimitPath, sandboxArgs, {
      ...options,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      cwd: undefined,
      env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    });
    if (!child?.stdio?.[3]?.end) {
      child?.kill?.("SIGKILL");
      throw new Error("Sandbox seccomp channel could not be established.");
    }
    child.stdio[3].end(networkSyscallFilter());
    return child;
  };
}
