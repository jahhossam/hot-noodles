import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_POSTER_BYTES = 2 * 1024 * 1024;
const PROFILE = "hn-view-once-v1";

function error(code) { return Object.assign(new Error(code), { code }); }
async function facts(file, max) {
  const info = await stat(file);
  if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 1 || info.size > max) throw error("validation_file_invalid");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { size: info.size, sha256: hash.digest("hex") };
}
function safeKey(value, prefix) {
  return typeof value === "string" && value.startsWith(prefix) && !value.startsWith("/") &&
    value.split("/").every(part => part && part !== "." && part !== "..");
}
function normalized(errorValue) {
  const value = typeof errorValue?.code === "string" ? errorValue.code.toLowerCase() : "technical_validation_failed";
  return /^[a-z0-9_]{1,64}$/.test(value) ? value : "technical_validation_failed";
}

export function createViewOnceValidationWorker({
  queue, repository, storage, validateMedia, workerId,
  leaseMs = 90_000, heartbeatEveryMs = 25_000,
  clock = () => new Date(), tempRoot = os.tmpdir(),
}) {
  if (!queue || !repository || !storage || typeof validateMedia !== "function") throw new TypeError("Validation worker adapters are required.");
  if (typeof workerId !== "string" || !/^[a-zA-Z0-9._:-]{1,80}$/.test(workerId)) throw new TypeError("Invalid validation worker identity.");
  if (!Number.isInteger(leaseMs) || leaseMs < 15_000 || leaseMs > 600_000 ||
      !Number.isInteger(heartbeatEveryMs) || heartbeatEveryMs < 1_000 || heartbeatEveryMs >= leaseMs / 2) {
    throw new TypeError("Invalid validation lease configuration.");
  }

  async function runOnce() {
    const job = await queue.claimNext({ workerId, leaseMs });
    if (!job) return { claimed: false };
    if (!UUID.test(job.id || "") || !UUID.test(job.upload_session_id || "") || !UUID.test(job.lease_token || "")) {
      throw error("validation_lease_invalid");
    }
    let lost = false;
    const abort = new AbortController();
    let heartbeat = null;
    const timer = setInterval(() => {
      if (heartbeat || lost) return;
      heartbeat = (async () => {
        try {
          const result = await queue.heartbeat({ jobId: job.id, leaseToken: job.lease_token, leaseMs });
          if (!result) { lost = true; abort.abort(); }
        } catch { lost = true; abort.abort(); }
        finally { heartbeat = null; }
      })();
    }, heartbeatEveryMs);
    let dir;
    const ensureLease = () => { if (lost) throw error("validation_lease_lost"); };
    try {
      const input = await repository.loadValidationInput({ uploadSessionId: job.upload_session_id });
      ensureLease();
      if (!input || input.sessionId !== job.upload_session_id || input.state !== "processed" ||
          !UUID.test(input.ownerId || "") || !input.rightsAttestedAt || input.rightsAttestedBy !== input.ownerId ||
          !Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) <= clock().getTime() ||
          !safeKey(input.renditionKey, "private/view-once-processed/") ||
          !safeKey(input.posterKey, "private/view-once-posters/") ||
          !Number.isSafeInteger(input.renditionSize) || input.renditionSize < 1 || input.renditionSize > MAX_VIDEO_BYTES ||
          !Number.isSafeInteger(input.posterSize) || input.posterSize < 1 || input.posterSize > MAX_POSTER_BYTES ||
          !SHA256.test(input.renditionSha256 || "") || !SHA256.test(input.posterSha256 || "") ||
          !Number.isInteger(input.durationMs) || input.durationMs < 1 || input.durationMs > 10_000) {
        throw error("validation_input_ineligible");
      }
      dir = await mkdtemp(path.join(tempRoot, "hn-view-once-validation-"));
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const videoPath = path.join(dir, "rendition.mp4");
      const posterPath = path.join(dir, "poster.jpg");
      const video = await storage.downloadToFile(input.renditionKey, videoPath, { mode: 0o600, maxBytes: MAX_VIDEO_BYTES, signal: abort.signal });
      const poster = await storage.downloadToFile(input.posterKey, posterPath, { mode: 0o600, maxBytes: MAX_POSTER_BYTES, signal: abort.signal });
      ensureLease();
      const videoFacts = await facts(videoPath, MAX_VIDEO_BYTES);
      const posterFacts = await facts(posterPath, MAX_POSTER_BYTES);
      if (video.size !== videoFacts.size || video.sha256 !== videoFacts.sha256 ||
          poster.size !== posterFacts.size || poster.sha256 !== posterFacts.sha256 ||
          videoFacts.size !== input.renditionSize || videoFacts.sha256 !== input.renditionSha256 ||
          posterFacts.size !== input.posterSize || posterFacts.sha256 !== input.posterSha256) {
        throw error("validation_storage_integrity_failed");
      }
      const report = await validateMedia(videoPath, posterPath, { signal: abort.signal });
      ensureLease();
      if (!report || report.profile !== PROFILE || report.durationMs !== input.durationMs ||
          report.videoCodec !== "h264" || report.pixelFormat !== "yuv420p" ||
          !Number.isInteger(report.width) || report.width < 2 || report.width > 1280 ||
          !Number.isInteger(report.height) || report.height < 2 || report.height > 1280 ||
          report.width * report.height > 1_638_400 ||
          !Number.isFinite(report.frameRate) || report.frameRate <= 0 || report.frameRate > 30.01 ||
          ![null, "aac"].includes(report.audioCodec) ||
          report.posterCodec !== "mjpeg" ||
          !Number.isInteger(report.posterWidth) || report.posterWidth < 1 || report.posterWidth > 720 ||
          !Number.isInteger(report.posterHeight) || report.posterHeight < 1 || report.posterHeight > 1280 ||
          report.fullDecodePassed !== true || report.moderationPerformed !== false) {
        throw error("validation_report_invalid");
      }
      const evidence = {
        profile: PROFILE,
        sessionId: input.sessionId,
        rendition: videoFacts,
        poster: posterFacts,
        durationMs: report.durationMs,
        width: report.width,
        height: report.height,
        frameRate: report.frameRate,
        videoCodec: report.videoCodec,
        pixelFormat: report.pixelFormat,
        audioCodec: report.audioCodec,
        posterCodec: report.posterCodec,
        posterWidth: report.posterWidth,
        posterHeight: report.posterHeight,
        fullDecodePassed: report.fullDecodePassed === true,
      };
      if (!evidence.fullDecodePassed) throw error("validation_full_decode_failed");
      const manifestSha256 = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
      ensureLease();
      const completed = await repository.completeValidationJob({
        jobId: job.id, leaseToken: job.lease_token, uploadSessionId: input.sessionId,
        profile: PROFILE, manifestSha256,
      });
      if (!completed) throw error("validation_lease_lost");
      return { claimed: true, completed: true, jobId: job.id, uploadSessionId: input.sessionId };
    } catch (caught) {
      if (!lost && caught?.code !== "validation_lease_lost") {
        await queue.fail({ jobId: job.id, leaseToken: job.lease_token, errorCode: normalized(caught) }).catch(() => null);
      }
      return { claimed: true, completed: false, jobId: job.id, errorCode: lost ? "validation_lease_lost" : normalized(caught) };
    } finally {
      clearInterval(timer);
      if (heartbeat) await heartbeat.catch(() => {});
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return { runOnce };
}
