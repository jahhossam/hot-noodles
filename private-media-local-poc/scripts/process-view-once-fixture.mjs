#!/usr/bin/env node
/**
 * Isolated View Once media-processing proof of concept.
 * Synthetic-fixture/worker-contract validation only; not wired into the API.
 * Run in a disposable, resource-limited worker before adapting for production.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_DURATION_SECONDS = 10;
const MAX_OUTPUT_WIDTH = 1280;
const MAX_OUTPUT_HEIGHT = 1280;
const PROCESS_TIMEOUT_MS = 60_000;
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;

function run(command, args, { timeoutMs = PROCESS_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ["ignore", "pipe", "pipe"], signal });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(command + " exceeded the " + timeoutMs + "ms processing deadline."));
    }, timeoutMs);
    child.stdout.on("data", chunk => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        child.kill("SIGKILL");
        finish(new Error(command + " produced excessive stdout."));
      } else stdout.push(chunk);
    });
    child.stderr.on("data", chunk => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_STDERR_BYTES) stderr.push(chunk);
    });
    child.once("error", error => finish(error));
    child.once("close", code => {
      const out = Buffer.concat(stdout).toString("utf8");
      const err = Buffer.concat(stderr).toString("utf8");
      if (code !== 0) finish(new Error(command + " exited " + code + ": " + err.slice(-2000)));
      else finish(null, { stdout: out, stderr: err });
    });
  });
}

async function probe(file, { signal } = {}) {
  const result = await run("ffprobe", [
    "-v", "error", "-show_format", "-show_streams", "-of", "json", file,
  ], { signal });
  try { return JSON.parse(result.stdout); }
  catch { throw new Error("FFprobe returned invalid structured output."); }
}

function validateSource(info) {
  const formatNames = String(info.format?.format_name || "").split(",");
  if (!formatNames.some(name => ["mov", "mp4"].includes(name))) {
    throw new Error("Unsupported container: a valid MP4-family container is required.");
  }
  const streams = info.streams || [];
  const videos = streams.filter(stream => stream.codec_type === "video");
  const audios = streams.filter(stream => stream.codec_type === "audio");
  if (videos.length !== 1 || audios.length > 1 || streams.length !== videos.length + audios.length) {
    throw new Error("Unsupported stream layout: require exactly one video, at most one audio, and no other streams.");
  }
  const video = videos[0];
  const duration = Number(video.duration || info.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SECONDS) {
    throw new Error("Actual probed View Once duration must be greater than 0 and no more than 10 seconds.");
  }
  const width = Number(video.width);
  const height = Number(video.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
      width * height > 8_294_400 || Math.max(width, height) > 3840) {
    throw new Error("Source video dimensions exceed the provisional View Once processing safety envelope.");
  }
  if (!["yuv420p", "yuvj420p", "yuv422p", "yuv444p", "nv12", "p010le"].includes(video.pix_fmt)) {
    throw new Error("Unsupported source pixel format.");
  }
  return { duration, width, height, videoCodec: video.codec_name, audio: audios.length === 1 };
}

async function sha256(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

export async function processViewOnce(inputPath, outputDirectory, { signal } = {}) {
  const source = path.resolve(inputPath);
  const outputDir = path.resolve(outputDirectory);
  const sourceInfo = await stat(source);
  if (!sourceInfo.isFile() || sourceInfo.size < 12) throw new Error("Source file is missing or too small.");
  await mkdir(outputDir, { recursive: true });

  const sourceProbe = await probe(source, { signal });
  const sourceFacts = validateSource(sourceProbe);
  const outputPath = path.join(outputDir, "view-once-processed.mp4");
  const posterPath = path.join(outputDir, "view-once-poster.jpg");

  await run("ffmpeg", [
    "-nostdin", "-hide_banner", "-v", "error", "-y", "-i", source,
    "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30,setsar=1",
    "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-pix_fmt", "yuv420p",
    "-b:v", "1800k", "-maxrate", "2200k", "-bufsize", "3600k", "-fps_mode", "cfr",
    "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-ar", "48000",
    "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart",
    outputPath,
  ], { signal });

  const outputProbe = await probe(outputPath, { signal });
  const outputFacts = validateSource(outputProbe);
  const outputVideo = outputProbe.streams.find(stream => stream.codec_type === "video");
  if (outputVideo.codec_name !== "h264" || outputVideo.pix_fmt !== "yuv420p" ||
      Number(outputVideo.width) > MAX_OUTPUT_WIDTH || Number(outputVideo.height) > MAX_OUTPUT_HEIGHT) {
    throw new Error("Processed video does not match the approved mobile output profile.");
  }
  if (outputFacts.duration > MAX_DURATION_SECONDS) throw new Error("Processed duration exceeded the View Once limit.");

  // Decode the entire rendition; a successful probe alone does not prove decodability.
  await run("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-i", outputPath, "-f", "null", "-"], { signal });
  await run("ffmpeg", [
    "-nostdin", "-hide_banner", "-v", "error", "-y", "-ss", "0.5", "-i", outputPath,
    "-frames:v", "1", "-vf", "scale=w='min(720,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease",
    "-map_metadata", "-1", "-q:v", "3", posterPath,
  ], { signal });
  const posterProbe = await probe(posterPath, { signal });
  if (!posterProbe.streams?.some(stream => stream.codec_type === "video")) {
    throw new Error("Generated poster failed image verification.");
  }
  const outputSize = (await stat(outputPath)).size;
  const posterSize = (await stat(posterPath)).size;
  if (outputSize < 1 || posterSize < 1) throw new Error("Processed output or poster is empty.");

  return {
    source: { bytes: sourceInfo.size, ...sourceFacts },
    output: {
      path: outputPath, bytes: outputSize, sha256: await sha256(outputPath),
      codec: outputVideo.codec_name, pixelFormat: outputVideo.pix_fmt,
      width: Number(outputVideo.width), height: Number(outputVideo.height),
      duration: outputFacts.duration,
    },
    poster: { path: posterPath, bytes: posterSize, sha256: await sha256(posterPath) },
    status: "technical_validation_passed",
    moderation: "not_performed",
    note: "Synthetic/local processing PoC only. This does not publish media or connect to the production API.",
  };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [input, outputDirectory] = process.argv.slice(2);
  if (!input || !outputDirectory) {
    process.stderr.write("Usage: node scripts/process-view-once-fixture.mjs <input.mp4> <output-directory>\n");
    process.exitCode = 2;
  } else {
    try {
      const result = await processViewOnce(input, outputDirectory);
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    } catch (error) {
      process.stderr.write("REJECTED: " + error.message + "\n");
      process.exitCode = 1;
    }
  }
}
