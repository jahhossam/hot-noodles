import http from "node:http";
import { randomUUID } from "node:crypto";
import { assets, FIXED_NOW, storageSeed } from "./fixtures.js";
import { MemoryStorageAdapter } from "./storage.js";
import {
  HttpError,
  resolveDemoActor,
  authorizeViewOnce,
  authorizeCreatorLibrary,
} from "./policy.js";
import { parseSingleRange } from "./range.js";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 4179);
const claims = new Map();
const storage = new MemoryStorageAdapter(storageSeed);
const assetById = new Map(assets.map((asset) => [asset.id, asset]));
let claimGeneration = 0;

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(payload));
}

async function sendMedia(request, response, asset) {
  const metadata = storage.getMetadata(asset.objectKey);
  if (!metadata) throw new HttpError(404, "Media object not found.");
  const range = parseSingleRange(request.headers.range, metadata.size);
  const start = range ? range.start : 0;
  const end = range ? range.end : metadata.size - 1;
  const body = storage.readRange(asset.objectKey, start, end);
  const headers = {
    "Content-Type": asset.contentType,
    "Content-Length": String(body.length),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
  };
  if (range) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + metadata.size;
  response.writeHead(range ? 206 : 200, headers);
  if (request.method === "HEAD") response.end();
  else response.end(body);
}

function matchPath(pathname, expression) {
  const match = expression.exec(pathname);
  return match && match[1] ? decodeURIComponent(match[1]) : null;
}

async function handle(request, response) {
  try {
    const url = new URL(request.url, "http://" + HOST + ":" + PORT);

    if (request.method === "GET" && url.pathname === "/health") {
      return sendJson(response, 200, {
        status: "local-mock-only",
        fixedClock: FIXED_NOW.toISOString(),
        productionConnected: false,
        storageProvider: "in-memory-fake",
      });
    }

    if (request.method === "POST") {
      const clipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/claim$/);
      if (clipId) {
        const actor = resolveDemoActor(request);
        const asset = assetById.get(clipId);
        if (!asset || asset.product !== "view_once" || asset.removedAt ||
            asset.publishedAt > FIXED_NOW || asset.expiresAt <= FIXED_NOW) {
          throw new HttpError(404, "Clip is unavailable.");
        }
        const key = clipId + ":" + actor;
        const existing = claims.get(key);
        if (existing && existing.state === "completed") {
          throw new HttpError(409, "This viewer has already completed this clip.");
        }
        if (existing && existing.state === "claimed") {
          return sendJson(response, 200, {
            claimId: existing.id,
            generation: existing.generation,
            state: existing.state,
          });
        }
        const claim = {
          id: randomUUID(),
          generation: ++claimGeneration,
          state: "claimed",
          claimedAt: FIXED_NOW.toISOString(),
          completedAt: null,
        };
        claims.set(key, claim);
        return sendJson(response, 201, {
          claimId: claim.id,
          generation: claim.generation,
          state: claim.state,
        });
      }

      const completeClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/complete$/);
      if (completeClipId) {
        const actor = resolveDemoActor(request);
        const asset = assetById.get(completeClipId);
        if (!asset) throw new HttpError(404, "Clip not found.");
        if (asset.product !== "view_once" || asset.removedAt ||
            asset.publishedAt > FIXED_NOW || asset.expiresAt <= FIXED_NOW) {
          throw new HttpError(404, "Clip is unavailable.");
        }
        const claim = claims.get(completeClipId + ":" + actor);
        if (!claim) throw new HttpError(403, "A current clip claim is required.");
        if (claim.state === "completed") {
          return sendJson(response, 200, { state: "completed", completedAt: claim.completedAt });
        }
        if (claim.state !== "claimed") throw new HttpError(403, "Claim is not active.");
        claim.state = "completed";
        claim.completedAt = FIXED_NOW.toISOString();
        return sendJson(response, 200, { state: claim.state, completedAt: claim.completedAt });
      }
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const viewOnceId = matchPath(url.pathname, /^\/media\/view-once\/([^/]+)$/);
      if (viewOnceId) {
        const actor = resolveDemoActor(request);
        const asset = assetById.get(viewOnceId);
        if (!asset) throw new HttpError(404, "Media not found.");
        authorizeViewOnce({ actor, asset, claims });
        return await sendMedia(request, response, asset);
      }

      const libraryId = matchPath(url.pathname, /^\/media\/library\/([^/]+)$/);
      if (libraryId) {
        const actor = resolveDemoActor(request);
        const asset = assetById.get(libraryId);
        if (!asset) throw new HttpError(404, "Media not found.");
        const operation = url.searchParams.get("download") === "1" ? "download" : "playback";
        authorizeCreatorLibrary({ actor, asset, operation });
        return await sendMedia(request, response, asset);
      }
    }

    return sendJson(response, 404, { error: "Route not found." });
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 416) {
        const pathname = new URL(request.url, "http://" + HOST + ":" + PORT).pathname;
        const assetId = matchPath(pathname, /^\/media\/(?:view-once|library)\/([^/]+)$/);
        const asset = assetId ? assetById.get(assetId) : null;
        const metadata = asset ? storage.getMetadata(asset.objectKey) : null;
        if (metadata) {
          response.writeHead(416, {
            "Content-Range": "bytes */" + metadata.size,
            "Cache-Control": "no-store",
          });
          return response.end();
        }
      }
      return sendJson(response, error.status, { error: error.message });
    }
    return sendJson(response, 500, { error: "Local mock error." });
  }
}

const server = http.createServer((request, response) => {
  void handle(request, response);
});
server.listen(PORT, HOST, () => {
  process.stdout.write("Hot-noodles private-media local mock: http://" + HOST + ":" + PORT + "\n");
});
