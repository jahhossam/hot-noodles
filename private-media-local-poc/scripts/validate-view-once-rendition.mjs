#!/usr/bin/env node
/** Independent second-pass technical validation. No moderation or rights conclusions. */
import { spawn } from "node:child_process";

const TIMEOUT_MS = 60_000;
const MAX_STDOUT = 2 * 1024 * 1024;
const MAX_STDERR = 256 * 1024;
const PROFILE = "hn-view-once-v1";

function run(command, args, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ["ignore", "pipe", "pipe"], signal });
    const stdout = [];
    const stderr = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(Object.assign(new Error("validator_process_timeout"), { code: "validator_process_timeout" }));
    }, TIMEOUT_MS);
    child.stdout.on("data", chunk => {
      outBytes += chunk.length;
      if (outBytes > MAX_STDOUT) {
        child.kill("SIGKILL");
        finish(Object.assign(new Error("validator_probe_output_limit"), { code: "validator_probe_output_limit" }));
      } else stdout.push(chunk);
    });
    child.stderr.on("data", chunk => {
      errBytes += chunk.length;
      if (errBytes <= MAX_STDERR) stderr.push(chunk);
    });
    child.once("error", cause => finish(Object.assign(new Error("validator_tool_unavailable"), { code: "validator_tool_unavailable", cause })));
    child.once("close", code => {
      if (code !== 0) finish(Object.assign(new Error("validator_tool_rejected_media"), { code: "validator_tool_rejected_media" }));
      else finish(null, { stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

async function probe(file, signal) {
  const result = await run("ffprobe", [
    "-v", "error", "-show_format", "-show_streams", "-of", "json", file,
  ], { signal });
  try { return JSON.parse(result.stdout); }
  catch { throw Object.assign(new Error("validator_probe_invalid"), { code: "validator_probe_invalid" }); }
}

function rate(value) {
  if (typeof value !== "string") return NaN;
  const [numerator, denominator] = value.split("/").map(Number);
  return denominator > 0 ? numerator / denominator : NaN;
}

export async function validateViewOnceRendition(videoPath, posterPath, { signal } = {}) {
  const videoInfo = await probe(videoPath, signal);
  const streams = videoInfo.streams || [];
  const videos = streams.filter(item => item.codec_type === "video");
  const audios = streams.filter(item => item.codec_type === "audio");
  if (videos.length !== 1 || audios.length > 1 || streams.length !== videos.length + audios.length) {
    throw Object.assign(new Error("validator_stream_layout_invalid"), { code: "validator_stream_layout_invalid" });
  }
  const video = videos[0];
  const duration = Number(video.duration || videoInfo.format?.duration);
  const width = Number(video.width);
  const height = Number(video.height);
  const averageFps = rate(video.avg_frame_rate);
  const fps = Number.isFinite(averageFps) && averageFps > 0 ? averageFps : rate(video.r_frame_rate);
  const container = String(videoInfo.format?.format_name || "").split(",");
  if (!container.includes("mov") && !container.includes("mp4")) throw Object.assign(new Error("validator_container_invalid"), { code: "validator_container_invalid" });
  if (video.codec_name !== "h264" || video.pix_fmt !== "yuv420p" ||
      !Number.isFinite(duration) || duration <= 0 || duration > 10 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
      width > 1280 || height > 1280 || width * height > 1_638_400 ||
      !Number.isFinite(fps) || fps <= 0 || fps > 30.01) {
    throw Object.assign(new Error("validator_video_profile_invalid"), { code: "validator_video_profile_invalid" });
  }
  const audio = audios[0] || null;
  if (audio && (audio.codec_name !== "aac" || Number(audio.sample_rate) < 1 ||
      Number(audio.sample_rate) > 48_000 || !Number.isFinite(Number(audio.sample_rate)) ||
      Number(audio.channels) < 1 || Number(audio.channels) > 2)) {
    throw Object.assign(new Error("validator_audio_profile_invalid"), { code: "validator_audio_profile_invalid" });
  }

  const posterInfo = await probe(posterPath, signal);
  const posterStreams = posterInfo.streams || [];
  const posterVideos = posterStreams.filter(item => item.codec_type === "video");
  if (posterVideos.length !== 1 || posterStreams.length !== 1 ||
      posterVideos[0].codec_name !== "mjpeg" ||
      !Number.isInteger(Number(posterVideos[0].width)) ||
      !Number.isInteger(Number(posterVideos[0].height)) ||
      Number(posterVideos[0].width) < 1 || Number(posterVideos[0].height) < 1 ||
      Number(posterVideos[0].width) > 720 || Number(posterVideos[0].height) > 1280) {
    throw Object.assign(new Error("validator_poster_profile_invalid"), { code: "validator_poster_profile_invalid" });
  }

  await run("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-i", videoPath, "-f", "null", "-"], { signal });
  await run("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-i", posterPath, "-f", "null", "-"], { signal });
  return {
    profile: PROFILE,
    durationMs: Math.round(duration * 1000),
    width,
    height,
    frameRate: Number(fps.toFixed(3)),
    videoCodec: video.codec_name,
    pixelFormat: video.pix_fmt,
    audioCodec: audio?.codec_name || null,
    posterCodec: posterVideos[0].codec_name,
    posterWidth: Number(posterVideos[0].width),
    posterHeight: Number(posterVideos[0].height),
    fullDecodePassed: true,
    moderationPerformed: false,
  };
}
