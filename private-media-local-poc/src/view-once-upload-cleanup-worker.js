const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;

function normalizedErrorCode(error) {
  const candidate = typeof error?.code === "string" ? error.code.toLowerCase() : "storage_cleanup_failed";
  if (!/^[a-z0-9_]{1,64}$/.test(candidate)) return "storage_cleanup_failed";
  const permanent = new Set([
    "storage_http_400", "storage_http_401", "storage_http_403",
    "storage_token_scope_denied", "worker_cleanup_scope_invalid",
    "cleanup_job_invalid", "cleanup_key_invalid",
  ]);
  return permanent.has(candidate) ? `permanent_${candidate}` : candidate;
}

export function createViewOnceUploadCleanupWorker({
  queue, storage, workerId, leaseMs = 90_000, heartbeatEveryMs = 25_000,
  clock = () => new Date(),
}) {
  if (!queue || !storage || typeof storage.deleteStagingObject !== "function") {
    throw new TypeError("Cleanup queue and lease-scoped Storage adapter are required.");
  }
  if (typeof workerId !== "string" || !/^[a-zA-Z0-9._:-]{1,80}$/.test(workerId) ||
      !Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 600_000 ||
      !Number.isInteger(heartbeatEveryMs) || heartbeatEveryMs < 1_000 || heartbeatEveryMs >= leaseMs / 2) {
    throw new TypeError("Cleanup worker identity or lease settings are invalid.");
  }

  async function runOnce() {
    const enqueued = typeof queue.enqueueExpired === "function"
      ? await queue.enqueueExpired({ now: clock().toISOString(), batchSize: 100 }) : 0;
    const job = await queue.claimNext({ workerId, now: clock().toISOString(), leaseMs });
    if (!job) return { claimed: false, enqueued };
    if (!UUID.test(job.id || "") || !UUID.test(job.upload_session_id || "") ||
        !UUID.test(job.lease_token || "") || job.bucket_id !== "private-media" ||
        typeof job.staging_object_key !== "string" ||
        !(job.staging_object_key.startsWith("staging/view-once/")) ||
        (job.cover_staging_object_key !== null && job.cover_staging_object_key !== undefined &&
          typeof job.cover_staging_object_key !== "string")) {
      throw Object.assign(new Error("Cleanup queue returned invalid immutable job metadata."), { code: "cleanup_job_invalid" });
    }

    let leaseLost = false;
    let heartbeatInFlight = null;
    const heartbeatTimer = setInterval(() => {
      if (heartbeatInFlight || leaseLost) return;
      heartbeatInFlight = (async () => {
        try {
          const renewed = await queue.heartbeat({
            jobId: job.id, leaseToken: job.lease_token,
            now: clock().toISOString(), leaseMs,
          });
          if (!renewed) leaseLost = true;
        } catch {
          leaseLost = true;
        } finally {
          heartbeatInFlight = null;
        }
      })();
    }, heartbeatEveryMs);
    heartbeatTimer.unref?.();

    try {
      const keys = [job.staging_object_key, job.cover_staging_object_key].filter(Boolean);
      for (const key of keys) {
        if (leaseLost) return { claimed: true, completed: false, leaseLost: true };
        if (!(key.startsWith("staging/view-once/") || key.startsWith("staging/view-once-covers/")) ||
            key.startsWith("/") || key.split("/").some(part => !part || part === "." || part === "..")) {
          throw Object.assign(new Error("Cleanup job contains an invalid staging key."), { code: "cleanup_key_invalid" });
        }
        await storage.deleteStagingObject(key, { cleanupJobId: job.id, leaseToken: job.lease_token });
      }
      if (heartbeatInFlight) await heartbeatInFlight;
      if (leaseLost) return { claimed: true, completed: false, leaseLost: true };
      const completed = await queue.complete({
        jobId: job.id, leaseToken: job.lease_token, now: clock().toISOString(),
      });
      return { claimed: true, completed: completed === true, leaseLost: completed !== true, enqueued };
    } catch (error) {
      if (heartbeatInFlight) await heartbeatInFlight;
      if (leaseLost) return { claimed: true, completed: false, leaseLost: true };
      const state = await queue.fail({
        jobId: job.id, leaseToken: job.lease_token,
        now: clock().toISOString(), errorCode: normalizedErrorCode(error),
      });
      return { claimed: true, completed: false, retryState: state, errorCode: normalizedErrorCode(error), enqueued };
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  return { runOnce };
}
