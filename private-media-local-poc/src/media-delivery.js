import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { Readable } from "node:stream";
import { parseSingleRange } from "./range.js";
import { HttpError } from "./policy.js";

const fixtureFiles = new Map([["library-video-a", "landscape-720p-audio-normalized.mp4"]]);

function fixturePathFor(assetId) {
  const directory = process.env.MEDIA_FIXTURE_DIR;
  const filename = fixtureFiles.get(assetId);
  return directory && filename ? join(resolve(directory), filename) : null;
}

export async function sendMedia(request, response, asset, { storage, attachment = false } = {}) {
  const filePath = fixturePathFor(asset.id);
  let metadata;
  if (filePath) {
    try {
      const file = await stat(filePath);
      if (!file.isFile()) throw new Error("Fixture is not a regular file.");
      metadata = { size: file.size };
    } catch {
      throw new HttpError(404, "Media object not found.");
    }
  } else {
    metadata = storage.getMetadata(asset.objectKey);
  }
  if (!metadata || metadata.size < 1) {
    throw Object.assign(new Error("Media object not found."), { status: 404 });
  }

  let range;
  try {
    range = parseSingleRange(request.headers.range, metadata.size);
  } catch (error) {
    if (error.status === 416) error.contentSize = metadata.size;
    throw error;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : metadata.size - 1;
  const headers = {
    "Content-Type": asset.contentType || "application/octet-stream",
    "Content-Length": String(end - start + 1),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (attachment) {
    const safeId = String(asset.id).replace(/[^a-zA-Z0-9_-]/g, "_");
    headers["Content-Disposition"] = 'attachment; filename="hot-noodles-' + safeId + '.bin"';
    headers["X-Download-Options"] = "noopen";
  }
  if (range) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + metadata.size;

  response.writeHead(range ? 206 : 200, headers);
  if (request.method === "HEAD") {
    response.end();
    return;
  }

  const stream = filePath
    ? createReadStream(filePath, { start, end, highWaterMark: 64 * 1024 })
    : Readable.from([storage.readRange(asset.objectKey, start, end)]);
  const stopOnDisconnect = () => {
    if (!response.writableEnded) stream.destroy();
  };
  request.once("aborted", stopOnDisconnect);
  response.once("close", stopOnDisconnect);
  stream.once("error", () => response.destroy());
  stream.pipe(response);
}
