# Creator Library processing host: hard disk quota prerequisite

## Status

The processing worker is intentionally not production-ready until its workspace is on a filesystem with an enforced aggregate quota. The current per-source, per-output, FFmpeg `-fs`, Docker file-size limit, and memory/CPU limits do **not** cap total disk usage across multiple jobs.

Do not start the processing worker on a general-purpose host filesystem.

## Required host design

Use a dedicated XFS filesystem or dedicated XFS-backed volume for Creator Library processing workspaces. Enable XFS project quotas at mount time (`prjquota` or `pquota`). Give the worker a dedicated project ID and assign its workspace directory to that project. Apply a hard block quota and, if inode exhaustion is in scope, a hard inode quota.

The quota must cover the complete worker workspace, including downloaded originals, transcoded video, posters, partial files, and abandoned files awaiting cleanup. It must not be a quota on only one job directory.

Keep Docker's per-container CPU, memory, PID, network, read-only-root, and file-size controls. A filesystem project quota is an additional host-level control, not a replacement.

## Provisioning checklist

A host administrator must:

1. Provision and mount a dedicated XFS volume for processing workspaces.
2. Confirm the mount is active with project quotas enabled.
3. Create a dedicated worker account and a dedicated project ID.
4. Map the worker workspace directory to that project ID using the host's XFS project configuration.
5. Initialize the project quota and set a **hard** block limit sized for the host's capacity. Set a hard inode limit where appropriate.
6. Verify the project quota report shows the expected project, hard limit, and current usage.
7. Test the limit with a controlled write that reaches the quota; confirm writes fail with an out-of-space/quota error, then remove the test data.
8. Verify the worker cannot write outside the dedicated workspace and that cleanup does not remove the quota boundary.
9. Record the mount, project ID, hard limits, and test evidence in the deployment record.

Do not treat a free-space check, application reservation counter, Docker `--ulimit fsize`, or FFmpeg `-fs` as proof of an aggregate quota. Those controls do not provide the required guarantee.

## Release gate

Before enabling production processing, the deployment must also have a startup preflight that verifies the configured workspace is on the intended quota-controlled mount and that the expected project hard limits are active. If the preflight cannot prove this, the worker must refuse to start.

The worker requires `CREATOR_LIBRARY_PROCESSING_WORKSPACE` to be an absolute path to an already-existing, non-symlink directory, and creates every job workspace beneath that path. It no longer falls back to the operating system's general temporary directory. Startup now also requires `CREATOR_LIBRARY_XFS_PROJECT_ID` and `CREATOR_LIBRARY_XFS_HARD_LIMIT_BLOCKS`. The preflight checks the workspace's mount is XFS with `prjquota`/`pquota`, checks the filesystem magic, checks kernel project-quota enforcement is ON, reads the directory's project ID with `xfs_io -c lsproj`, and verifies the project's reported hard block limit (in 1 KiB units, as reported by `xfs_quota report -b`) exactly matches the configured value with no soft limit. Missing tools, missing mount options, mismatches, or unreadable reports stop startup. The host must provide `xfs_quota` and `xfs_io` in the worker's PATH.

This code-level preflight has unit tests using controlled command output; it does not prove that a real deployment's quota rejects writes at the limit. The host-side controlled write test below remains mandatory.

The repository currently has no verified processing-host mount, project ID, or quota configuration. This document records the infrastructure requirement; it does not claim the quota has been provisioned or tested.
