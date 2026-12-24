import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_RENDITION_BYTES = 50 * 1024 * 1024;
const MAX_POSTER_BYTES = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;

function workerError(code) { const error = new Error(code); error.code = code; return error; }

class LeaseLostError extends Error {
  constructor() { super("Processing lease is no longer owned by this worker."); this.code = "lease_lost"; }
}

async function fileFacts(filePath, maximumBytes) {
  const info = await stat(filePath);
  if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 1 || info.size > maximumBytes) {
    throw workerError("worker_output_invalid");
  }
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return { size: info.size, sha256: digest.digest("hex") };
}

function assertPrivateKey(key, prefix) {
  if (typeof key !== "string" || !key.startsWith(prefix) || key.startsWith("/") ||
      key.split("/").some(part => !part || part === "." || part === "..")) {
    throw workerError("worker_storage_key_invalid");
  }
}

function inside(directory, candidate) {
  const root = path.resolve(directory) + path.sep;
  return path.resolve(candidate).startsWith(root);
}

function normalizedErrorCode(error) {
  const candidate = typeof error?.code === "string" ? error.code.toLowerCase() : "processing_failed";
  return /^[a-z0-9_]{1,64}$/.test(candidate) ? candidate : "processing_failed";
}

/**
 * Orchestrates one durable job. Adapters are intentionally injected:
 * - repository.loadProcessingInput() reloads authoritative DB metadata.
 * - repository.completeProcessingJob() must atomically fence the lease, persist
 *   rendition metadata, set the session to a non-publishable processed state, and complete the job.
 * - storage methods must stream and enforce exact-object authorization.
 * This module does not create an HTTP endpoint or start itself on import.
 */
export function createViewOnceProcessingWorker({
  queue, repository, storage, processMedia, workerId,
  leaseMs = 90_000, heartbeatEveryMs = 25_000,
  clock = () => new Date(), tempRoot = os.tmpdir(),
}) {
  if (!queue || !repository || !storage || typeof processMedia !== "function") {
    throw new TypeError("Queue, repository, storage and media processor adapters are required.");
  }
  if (typeof workerId !== "string" || !/^[a-zA-Z0-9._:-]{1,80}$/.test(workerId)) {
    throw new TypeError("A bounded worker identity is required.");
  }
  if (!Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 600_000 ||
      !Number.isInteger(heartbeatEveryMs) || heartbeatEveryMs < 1_000 ||
      heartbeatEveryMs >= leaseMs / 2) {
    throw new TypeError("Worker lease and heartbeat intervals are invalid.");
  }

  async function runOnce() {
    const claimedAt = clock().toISOString();
    const job = await queue.claimNext({ workerId, now: claimedAt, leaseMs });
    if (!job) return { claimed: false };
    if (!UUID.test(job.id || "") || !UUID.test(job.upload_session_id || "") || !job.lease_token) {
      throw new Error("Queue returned an invalid processing lease.");
    }

    let leaseLost = false;
    const abortController = new AbortController();
    let heartbeatInFlight = null;
    const heartbeatTimer = setInterval(() => {
      if (heartbeatInFlight || leaseLost) return;
      heartbeatInFlight = (async () => {
        try {
          const renewed = await queue.heartbeat({
            jobId: job.id, leaseToken: job.lease_token,
            now: clock().toISOString(), leaseMs,
          });
          if (!renewed) { leaseLost = true; abortController.abort(); }
        } catch {
          leaseLost = true;
          abortController.abort();
        } finally {
          heartbeatInFlight = null;
        }
      })();
    }, heartbeatEveryMs);

    let workDirectory = null;
    const ensureLease = () => { if (leaseLost) throw new LeaseLostError(); };
    try {
      const input = await repository.loadProcessingInput({
        uploadSessionId: job.upload_session_id,
        now: clock().toISOString(),
      });
      ensureLease();
      if (!input || input.sessionId !== job.upload_session_id ||
          input.state !== "finalized" || !UUID.test(input.ownerId || "") ||
          !UUID.test(input.assetId || "") ||
          !Number.isSafeInteger(input.expectedSize) || input.expectedSize < 1 ||
          input.expectedSize > MAX_SOURCE_BYTES || !SHA256.test(input.expectedSha256 || "") ||
          !Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) <= Date.parse(clock().toISOString())) {
        throw workerError("worker_upload_metadata_invalid");
      }
      assertPrivateKey(input.quarantineObjectKey, "private/view-once/");
      workDirectory = await mkdtemp(path.join(tempRoot, "hn-view-once-"));
      await mkdir(workDirectory, { recursive: true, mode: 0o700 });
      const sourcePath = path.join(workDirectory, "quarantine-source.mp4");
      const outputDirectory = path.join(workDirectory, "processed");
      await mkdir(outputDirectory, { mode: 0o700 });
      await storage.downloadToFile(input.quarantineObjectKey, sourcePath, {
        mode: 0o600, maxBytes: MAX_SOURCE_BYTES, signal: abortController.signal,
      });
      ensureLease();

      const sourceFacts = await fileFacts(sourcePath, MAX_SOURCE_BYTES);
      if (sourceFacts.size !== input.expectedSize || sourceFacts.sha256 !== input.expectedSha256.toLowerCase()) {
        throw workerError("worker_source_integrity_failed");
      }

      const manifest = await processMedia(sourcePath, outputDirectory, { signal: abortController.signal });
      ensureLease();
      const renditionPath = manifest?.output?.path;
      const posterPath = manifest?.poster?.path;
      if (!renditionPath || !posterPath || !inside(outputDirectory, renditionPath) || !inside(outputDirectory, posterPath)) {
        throw workerError("worker_processor_output_invalid");
      }
      const rendition = await fileFacts(renditionPath, MAX_RENDITION_BYTES);
      const poster = await fileFacts(posterPath, MAX_POSTER_BYTES);
      if (manifest.output.sha256 !== rendition.sha256 || manifest.output.bytes !== rendition.size ||
          manifest.poster.sha256 !== poster.sha256 || manifest.poster.bytes !== poster.size ||
          manifest.status !== "technical_validation_passed" ||
          manifest.moderation !== "not_performed") {
        throw workerError("worker_processor_manifest_mismatch");
      }
      ensureLease();

      const renditionKey = `private/view-once-processed/${input.sessionId}.mp4`;
      const posterKey = `private/view-once-posters/${input.sessionId}.jpg`;
      assertPrivateKey(renditionKey, "private/view-once-processed/");
      assertPrivateKey(posterKey, "private/view-once-posters/");
      await storage.putFileIdempotent({
        key: renditionKey, filePath: renditionPath, contentType: "video/mp4",
        expectedSize: rendition.size, expectedSha256: rendition.sha256, signal: abortController.signal,
      });
      ensureLease();
      await storage.putFileIdempotent({
        key: posterKey, filePath: posterPath, contentType: "image/jpeg",
        expectedSize: poster.size, expectedSha256: poster.sha256, signal: abortController.signal,
      });
      ensureLease();

      const durationMs = Math.round(Number(manifest.output.duration) * 1000);
      if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 10_000) {
        throw workerError("worker_processed_duration_invalid");
      }
      const completed = await repository.completeProcessingJob({
        jobId: job.id, leaseToken: job.lease_token,
        uploadSessionId: input.sessionId,
        rendition: { objectKey: renditionKey, ...rendition, contentType: "video/mp4" },
        poster: { objectKey: posterKey, ...poster, contentType: "image/jpeg" },
        durationMs,
        now: clock().toISOString(),
      });
      if (!completed) throw new LeaseLostError();
      return { claimed: true, completed: true, jobId: job.id, uploadSessionId: input.sessionId };
    } catch (error) {
      if (!leaseLost && error?.code !== "lease_lost") {
        await queue.fail({
          jobId: job.id, leaseToken: job.lease_token,
          now: clock().toISOString(), errorCode: normalizedErrorCode(error),
        }).catch(() => null);
      }
      return {
        claimed: true, completed: false, jobId: job.id,
        errorCode: leaseLost ? "lease_lost" : normalizedErrorCode(error),
      };
    } finally {
      clearInterval(heartbeatTimer);
      if (heartbeatInFlight) await heartbeatInFlight.catch(() => {});
      if (workDirectory) await rm(workDirectory, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { runOnce };
}
