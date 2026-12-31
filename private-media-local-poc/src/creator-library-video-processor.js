import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const MAX_SOURCE_BYTES = 300 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 220 * 1024 * 1024;
const MAX_POSTER_BYTES = 2 * 1024 * 1024;
const MAX_DURATION_SECONDS = 900;
const MAX_PROBE_OUTPUT_BYTES = 1024 * 1024;

function processorError(code) {
  return Object.assign(new Error("Creator Library video processing failed."), { code });
}

function runCommand(binary, args, { signal, cwd, spawnProcess = spawn, timeoutMs = 5 * 60 * 1000, maxStdoutBytes = MAX_PROBE_OUTPUT_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(processorError("lease_lost"));
    const child = spawnProcess(binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH || "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
      windowsHide: true,
      cwd,
    });
    let stdout = Buffer.alloc(0);
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error); else resolve(value);
    };
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(processorError("lease_lost"));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(processorError("processor_timeout"));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", chunk => {
      if (stdout.length + chunk.length > maxStdoutBytes) {
        child.kill("SIGKILL");
        finish(processorError("processor_output_limit"));
        return;
      }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on("data", chunk => {
      if (stderr.length < 32_768) stderr += chunk.toString("utf8").slice(0, 32_768 - stderr.length);
    });
    child.once("error", () => finish(processorError("processor_binary_unavailable")));
    child.once("close", code => {
      if (code === 0) finish(null, stdout.toString("utf8"));
      else finish(processorError(binary === "ffprobe" ? "ffprobe_rejected" : "ffmpeg_transcode_failed"));
    });
  });
}

function rational(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/.test(value)) return NaN;
  const [numerator, denominator] = value.split("/").map(Number);
  return denominator > 0 ? numerator / denominator : NaN;
}

async function facts(path, maxBytes) {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 1 || metadata.size > maxBytes) {
    throw processorError("processed_output_size_invalid");
  }
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return { sizeBytes: metadata.size, sha256: digest.digest("hex") };
}

function validateProbe(probe, { output = false } = {}) {
  if (!probe || !Array.isArray(probe.streams) || !probe.format) throw processorError("media_probe_invalid");
  const videos = probe.streams.filter(stream => stream.codec_type === "video");
  const audios = probe.streams.filter(stream => stream.codec_type === "audio");
  if (videos.length !== 1 || audios.length > 1 || videos.length + audios.length !== probe.streams.length) {
    throw processorError("media_stream_layout_rejected");
  }
  const video = videos[0];
  const duration = Number(probe.format.duration ?? video.duration);
  const width = Number(video.width), height = Number(video.height);
  const frameRate = rational(video.avg_frame_rate || video.r_frame_rate);
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SECONDS ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 ||
      (width >= height ? width > 1920 || height > 1080 : width > 1080 || height > 1920) ||
      !Number.isFinite(frameRate) || frameRate <= 0 || frameRate > (output ? 30.1 : 60)) {
    throw processorError("media_technical_limits_rejected");
  }
  if (output && (video.codec_name !== "h264" || video.pix_fmt !== "yuv420p" ||
      (audios.length === 1 && audios[0].codec_name !== "aac"))) {
    throw processorError("media_output_profile_invalid");
  }
  return { durationSeconds: duration, width, height };
}

export function createCreatorLibraryVideoProcessor({
  downloadSource,
  scanSource,
  ffmpegPath = "ffmpeg",
  ffprobePath = "ffprobe",
  maxSourceBytes = MAX_SOURCE_BYTES,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  maxPosterBytes = MAX_POSTER_BYTES,
  maxDurationSeconds = MAX_DURATION_SECONDS,
  commandTimeoutMs = 5 * 60 * 1000,
  run = runCommand,
  spawnProcess = spawn,
  workspaceRoot,
}) {
  if (typeof downloadSource !== "function" ||
      typeof scanSource !== "function" ||
      typeof run !== "function" ||
      typeof spawnProcess !== "function" ||
      typeof workspaceRoot !== "string" || !isAbsolute(workspaceRoot) ||
      !Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1 || maxSourceBytes > MAX_SOURCE_BYTES ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_OUTPUT_BYTES ||
      !Number.isSafeInteger(maxPosterBytes) || maxPosterBytes < 1 || maxPosterBytes > MAX_POSTER_BYTES ||
      !Number.isFinite(maxDurationSeconds) || maxDurationSeconds <= 0 || maxDurationSeconds > MAX_DURATION_SECONDS ||
      !Number.isInteger(commandTimeoutMs) || commandTimeoutMs < 1000 || commandTimeoutMs > 15 * 60 * 1000) {
    throw new TypeError("A verified source downloader and bounded media-processing profile are required.");
  }

  async function process({ input, signal, ensureLease, jobId, leaseToken }) {
    const directory = await mkdtemp(join(workspaceRoot, "creator-library-worker-"));
    let keepDirectory = false;
    try {
      const sourcePath = join(directory, "source.bin");
      const videoPath = join(directory, "video.mp4");
      const posterPath = join(directory, "poster.jpg");
      await downloadSource({ input, destinationPath: sourcePath, jobId, leaseToken, signal });
      ensureLease?.();

      const sourceInfo = await lstat(sourcePath);
      if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink() ||
          sourceInfo.size !== input.expectedSizeBytes || sourceInfo.size > maxSourceBytes) {
        throw processorError("processing_source_size_mismatch");
      }
      const sourceFacts = await facts(sourcePath, maxSourceBytes);
      if (sourceFacts.sha256 !== input.expectedSha256) throw processorError("processing_source_checksum_mismatch");

      await scanSource({ filePath: sourcePath, signal });
      ensureLease?.();

      const probeText = await run(ffprobePath, [
        "-v", "error", "-show_entries",
        "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,r_frame_rate,duration",
        "-of", "json", sourcePath,
      ], { signal, cwd: directory, spawnProcess, timeoutMs: commandTimeoutMs });
      let sourceProbe;
      try { sourceProbe = JSON.parse(probeText); } catch { throw processorError("media_probe_invalid"); }
      const sourceProfile = validateProbe(sourceProbe);
      if (sourceProfile.durationSeconds > maxDurationSeconds) throw processorError("media_duration_limit_rejected");
      ensureLease?.();

      const landscape = sourceProfile.width >= sourceProfile.height;
      const maxWidth = landscape ? 1280 : 720;
      const maxHeight = landscape ? 720 : 1280;
      const filter = "scale=" + maxWidth + ":" + maxHeight +
        ":force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30,setsar=1";
      await run(ffmpegPath, [
        "-nostdin", "-hide_banner", "-loglevel", "error", "-i", sourcePath,
        "-map", "0:v:0", "-map", "0:a:0?",
        "-vf", filter, "-c:v", "libx264", "-profile:v", "main",
        "-pix_fmt", "yuv420p", "-r", "30", "-fps_mode", "cfr",
        "-b:v", "1800k", "-maxrate", "2200k", "-bufsize", "3600k",
        "-c:a", "aac", "-b:a", "96k", "-ac", "2",
        "-map_metadata", "-1", "-map_chapters", "-1",
        "-movflags", "+faststart", "-fs", String(maxOutputBytes), "-y", videoPath,
      ], { signal, cwd: directory, spawnProcess, timeoutMs: commandTimeoutMs, maxStdoutBytes: 64 * 1024 });
      ensureLease?.();

      const outputProbeText = await run(ffprobePath, [
        "-v", "error", "-show_entries",
        "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,r_frame_rate,duration",
        "-of", "json", videoPath,
      ], { signal, cwd: directory, spawnProcess, timeoutMs: commandTimeoutMs });
      let outputProbe;
      try { outputProbe = JSON.parse(outputProbeText); } catch { throw processorError("media_output_probe_invalid"); }
      const outputProfile = validateProbe(outputProbe, { output: true });
      if (outputProfile.durationSeconds > maxDurationSeconds) throw processorError("media_output_duration_invalid");

      await run(ffmpegPath, [
        "-nostdin", "-hide_banner", "-loglevel", "error",
        "-ss", String(Math.min(1, outputProfile.durationSeconds / 2)),
        "-i", videoPath, "-frames:v", "1",
        "-vf", "scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-q:v", "3", "-map_metadata", "-1", "-fs", String(maxPosterBytes), "-y", posterPath,
      ], { signal, cwd: directory, spawnProcess, timeoutMs: commandTimeoutMs, maxStdoutBytes: 64 * 1024 });
      ensureLease?.();

      const video = await facts(videoPath, maxOutputBytes);
      const poster = await facts(posterPath, maxPosterBytes);
      keepDirectory = true;
      return {
        title: "Untitled video",
        description: "",
        durationSeconds: outputProfile.durationSeconds,
        video: { filePath: videoPath, ...video, sha256: video.sha256 },
        poster: { filePath: posterPath, ...poster, sha256: poster.sha256 },
        cleanup: () => rm(directory, { recursive: true, force: true }),
      };
    } finally {
      if (!keepDirectory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { process };
}
