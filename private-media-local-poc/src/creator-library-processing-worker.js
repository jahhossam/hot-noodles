import { randomUUID } from "node:crypto";

function normalizedErrorCode(error) {
  const candidate = typeof error?.code === "string" ? error.code : "processing_failed";
  return /^[a-z0-9_]{1,100}$/i.test(candidate) ? candidate.toLowerCase() : "processing_failed";
}

/**
 * Lease-fenced Creator Library worker orchestration.
 * The processor owns sandboxed media parsing/transcoding; this module owns
 * queue leases, exact output registration and atomic draft completion.
 */
export function createCreatorLibraryProcessingWorker({
  repository,
  processor,
  outputRegistry,
  clock = () => new Date(),
  leaseMs = 120_000,
  heartbeatIntervalMs = 30_000,
  retryDelayMs = 30_000,
  createAssetId = randomUUID,
}) {
  if (!repository ||
      typeof repository.claimNextProcessingJob !== "function" ||
      typeof repository.loadProcessingInput !== "function" ||
      typeof repository.heartbeatProcessingJob !== "function" ||
      typeof repository.failProcessingJob !== "function" ||
      typeof repository.completeProcessingJob !== "function" ||
      !processor || typeof processor.process !== "function" ||
      !outputRegistry || typeof outputRegistry.registerOutput !== "function" ||
      typeof clock !== "function" ||
      !Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 900_000 ||
      !Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1_000 ||
      heartbeatIntervalMs >= leaseMs / 2 ||
      !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 86_400_000 ||
      typeof createAssetId !== "function") {
    throw new TypeError("Durable repository, isolated processor and exact output registry dependencies are required.");
  }

  async function runOnce() {
    const claimedAt = clock();
    if (!(claimedAt instanceof Date) || !Number.isFinite(claimedAt.getTime())) {
      throw new TypeError("Creator Library worker clock is invalid.");
    }
    const job = await repository.claimNextProcessingJob({
      now: claimedAt.toISOString(), leaseMs,
    });
    if (!job) return { claimed: false };

    const controller = new AbortController();
    let heartbeatInFlight = null;
    let leaseLost = false;
    let work = null;
    const ensureLease = () => {
      if (leaseLost || controller.signal.aborted) {
        throw Object.assign(new Error("Creator Library processing lease was lost."), { code: "lease_lost" });
      }
    };
    const heartbeat = async () => {
      if (heartbeatInFlight) return heartbeatInFlight;
      heartbeatInFlight = (async () => {
        const at = clock();
        const renewed = await repository.heartbeatProcessingJob({
          jobId: job.id, leaseToken: job.leaseToken,
          now: at.toISOString(), leaseMs,
        });
        if (!renewed) {
          leaseLost = true;
          controller.abort();
          return false;
        }
        return true;
      })();
      try { return await heartbeatInFlight; }
      catch (error) {
        leaseLost = true;
        controller.abort(error);
        throw error;
      } finally { heartbeatInFlight = null; }
    };
    const heartbeatTimer = setInterval(() => {
      heartbeat().catch(() => {});
    }, heartbeatIntervalMs);

    try {
      const input = await repository.loadProcessingInput({
        uploadSessionId: job.uploadSessionId,
        jobId: job.id,
        leaseToken: job.leaseToken,
        now: clock().toISOString(),
      });
      if (!input) throw Object.assign(new Error("Verified upload input is unavailable under the active lease."), {
        code: "processing_input_unavailable",
      });
      ensureLease();

      work = await processor.process({
        input, signal: controller.signal, ensureLease,
        jobId: job.id, leaseToken: job.leaseToken,
      });
      ensureLease();
      if (!work || !work.video || !Number.isFinite(work.durationSeconds) ||
          work.durationSeconds <= 0 || work.durationSeconds > 900 ||
          typeof work.title !== "string" || !work.title.trim() || work.title.trim().length > 120 ||
          typeof work.description !== "string" || work.description.length > 3000) {
        throw Object.assign(new Error("Processed Creator Library output manifest is invalid."), {
          code: "processing_manifest_invalid",
        });
      }

      const video = await outputRegistry.registerOutput({
        kind: "video",
        creatorId: input.creatorId,
        uploadSessionId: input.sessionId,
        processingJobId: job.id,
        leaseToken: job.leaseToken,
        ...work.video,
      });
      ensureLease();

      let posterMediaId = null;
      if (work.poster) {
        const poster = await outputRegistry.registerOutput({
          kind: "poster",
          creatorId: input.creatorId,
          uploadSessionId: input.sessionId,
          processingJobId: job.id,
          leaseToken: job.leaseToken,
          ...work.poster,
        });
        posterMediaId = poster.mediaId;
      }
      ensureLease();

      const completed = await repository.completeProcessingJob({
        jobId: job.id,
        leaseToken: job.leaseToken,
        now: clock().toISOString(),
        asset: {
          id: createAssetId(),
          videoMediaId: video.mediaId,
          posterMediaId,
          title: work.title.trim(),
          description: work.description,
          durationSeconds: work.durationSeconds,
        },
      });
      if (!completed) {
        leaseLost = true;
        throw Object.assign(new Error("Creator Library processing lease was lost before completion."), {
          code: "lease_lost",
        });
      }
      return { claimed: true, completed: true, jobId: job.id, assetId: completed.asset.id };
    } catch (error) {
      const lost = leaseLost || error?.code === "lease_lost";
      if (!lost) {
        await repository.failProcessingJob({
          jobId: job.id,
          leaseToken: job.leaseToken,
          errorCode: normalizedErrorCode(error),
          now: clock().toISOString(),
          retryDelayMs,
        }).catch(() => null);
      }
      return {
        claimed: true,
        completed: false,
        jobId: job.id,
        errorCode: lost ? "lease_lost" : normalizedErrorCode(error),
      };
    } finally {
      clearInterval(heartbeatTimer);
      if (heartbeatInFlight) await heartbeatInFlight.catch(() => {});
      if (typeof work?.cleanup === "function") await Promise.resolve().then(() => work.cleanup()).catch(() => {});
    }
  }

  return { runOnce };
}
