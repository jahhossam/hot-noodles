import { parseSingleRange } from "./range.js";
import { HttpError } from "./policy.js";

export async function sendMedia(request, response, asset, { storage, attachment = false } = {}) {
  const metadata = await storage.getObjectMetadata(asset.objectKey);
  if (!metadata || metadata.size < 1) {
    throw new HttpError(404, "Media object not found.");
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

  const stream = await storage.createReadStream(asset.objectKey, { start, end, partial: Boolean(range), highWaterMark: 64 * 1024 });
  const stopOnDisconnect = () => {
    if (!response.writableEnded) stream.destroy();
  };
  request.once("aborted", stopOnDisconnect);
  response.once("close", stopOnDisconnect);
  stream.once("error", () => response.destroy());
  stream.pipe(response);
}
