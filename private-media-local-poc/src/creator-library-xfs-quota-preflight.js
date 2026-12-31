import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { readFile, statfs } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";

const execFile = promisify(execFileCallback);
const XFS_MAGIC = 0x58465342;

function fail(message) {
  throw new Error("Creator Library hard-quota preflight failed: " + message);
}

function decodeMountPath(value) {
  return value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function findMount(mountInfo, target) {
  const matches = mountInfo.split("\n").flatMap(line => {
    const [left, right] = line.split(" - ");
    if (!right) return [];
    const fields = left.split(" ");
    const after = right.split(" ");
    const mountPoint = decodeMountPath(fields[4] || "");
    if (target !== mountPoint && !target.startsWith(mountPoint.endsWith(sep) ? mountPoint : mountPoint + sep)) return [];
    return [{ mountPoint, fsType: after[0], options: (fields[5] || "") + "," + (after[2] || "") }];
  }).sort((a, b) => b.mountPoint.length - a.mountPoint.length);
  return matches[0] || null;
}

export async function verifyCreatorLibraryXfsProjectQuota({
  workspaceRoot,
  projectId,
  hardLimitBlocks,
  mountInfoPath = "/proc/self/mountinfo",
  run = execFile,
  read = readFile,
  getStatfs = statfs,
}) {
  if (typeof workspaceRoot !== "string" || !isAbsolute(workspaceRoot) ||
      !Number.isSafeInteger(projectId) || projectId < 1 ||
      !Number.isSafeInteger(hardLimitBlocks) || hardLimitBlocks < 1) {
    fail("workspace path, project ID and positive hard block limit must be configured.");
  }

  const info = await read(mountInfoPath, "utf8").catch(() => fail("cannot read mount information."));
  const mount = findMount(info, workspaceRoot);
  if (!mount || mount.fsType !== "xfs") fail("workspace is not on an XFS mount.");
  if (!/(^|,)(prjquota|pquota)(,|$)/.test(mount.options)) fail("XFS project quotas are not enabled in mount options.");

  const fs = await getStatfs(workspaceRoot).catch(() => fail("cannot inspect workspace filesystem."));
  if (Number(fs.type) !== XFS_MAGIC) fail("workspace filesystem magic is not XFS.");

  const [state, project, report] = await Promise.all([
    run("xfs_quota", ["-x", "-c", "state -p", mount.mountPoint]),
    run("xfs_io", ["-c", "stat", workspaceRoot]),
    run("xfs_quota", ["-x", "-c", "report -p -n -b", mount.mountPoint]),
  ]).catch(() => fail("XFS quota utilities could not verify project enforcement and assignment."));

  const stateText = String(state.stdout || "");
  if (!/Project quota state/i.test(stateText) || !/Enforcement:\s*ON/i.test(stateText)) {
    fail("kernel project-quota enforcement is not ON.");
  }

  const projectText = String(project.stdout || "");
  const assigned = projectText.match(/(?:^|\\n)\\s*projid:\\s*(\\d+)\\s*(?:\\n|$)/i);
  if (!assigned || Number(assigned[1]) !== projectId) fail("workspace directory is not assigned to the configured XFS project ID.");

  const reportText = String(report.stdout || "");
  const row = reportText.split("\n").map(line => line.trim()).find(line => {
    const match = line.match(/^#?(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)(?:\\s|$)/);
    return match && Number(match[1]) === projectId;
  });
  if (!row) fail("configured project ID is absent from the XFS block-quota report.");
  const values = row.match(/^#?(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)(?:\\s|$)/);
  if (!values || Number(values[3]) !== 0 || Number(values[4]) !== hardLimitBlocks) {
    fail("project hard block limit does not exactly match the configured limit (soft limit must be zero).");
  }
  return { mountPoint: mount.mountPoint, projectId, hardLimitBlocks, enforced: true };
}
