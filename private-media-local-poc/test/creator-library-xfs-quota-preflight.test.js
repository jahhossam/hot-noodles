import test from "node:test";
import assert from "node:assert/strict";
import { verifyCreatorLibraryXfsProjectQuota } from "../src/creator-library-xfs-quota-preflight.js";

const mountInfo = "41 30 8:1 / /srv/creator-library rw,relatime,prjquota - xfs /dev/sdb rw,prjquota";
const options = {
  workspaceRoot: "/srv/creator-library/jobs",
  projectId: 42,
  hardLimitBlocks: 1048576,
  read: async () => mountInfo,
  getStatfs: async () => ({ type: 0x58465342 }),
  run: async (binary, args) => {
    if (binary === "xfs_io") return { stdout: "stat: \\nprojid: 42\\n" };
    if (args.includes("state -p")) return { stdout: "Project quota state on /srv/creator-library\\n  Accounting: ON\\n  Enforcement: ON\\n" };
    return { stdout: "Project quota on /srv/creator-library\\nProject ID Used Soft Hard Warn/Grace\\n#42 10 0 1048576 00 [------]\\n" };
  },
};

test("XFS quota preflight accepts the exact enforced project hard limit", async () => {
  const result = await verifyCreatorLibraryXfsProjectQuota(options);
  assert.deepEqual(result, {
    mountPoint: "/srv/creator-library",
    projectId: 42,
    hardLimitBlocks: 1048576,
    enforced: true,
  });
});

test("XFS quota preflight rejects non-XFS mounts", async () => {
  await assert.rejects(
    verifyCreatorLibraryXfsProjectQuota({ ...options, read: async () => mountInfo.replace(" - xfs ", " - ext4 ") }),
    /not on an XFS mount/,
  );
});

test("XFS quota preflight rejects disabled project quota mount options", async () => {
  await assert.rejects(
    verifyCreatorLibraryXfsProjectQuota({ ...options, read: async () => mountInfo.replace("prjquota", "noquota") }),
    /project quotas are not enabled/,
  );
});

test("XFS quota preflight rejects a workspace assigned to another project", async () => {
  await assert.rejects(
    verifyCreatorLibraryXfsProjectQuota({ ...options, run: async (binary, args) =>
      binary === "xfs_io" ? { stdout: "projid: 99\\n" } : options.run(binary, args) }),
    /not assigned to the configured XFS project ID/,
  );
});

test("XFS quota preflight rejects a missing or mismatched hard block limit", async () => {
  await assert.rejects(
    verifyCreatorLibraryXfsProjectQuota({ ...options, run: async (binary, args) =>
      binary === "xfs_quota" && args.includes("report -p -n -b")
        ? { stdout: "#42 10 0 2048 00 [------]\\n" }
        : options.run(binary, args) }),
    /hard block limit does not exactly match/,
  );
});

test("XFS quota preflight rejects enforcement that is not ON", async () => {
  await assert.rejects(
    verifyCreatorLibraryXfsProjectQuota({ ...options, run: async (binary, args) =>
      binary === "xfs_quota" && args.includes("state -p")
        ? { stdout: "Project quota state\\n  Enforcement: OFF\\n" }
        : options.run(binary, args) }),
    /enforcement is not ON/,
  );
});
