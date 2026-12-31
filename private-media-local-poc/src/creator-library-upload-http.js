import { readSupabaseBearerToken } from "./supabase-auth.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const CONTENT_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_JSON_BYTES = 8192;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(JSON.stringify(body));
}

async function readJson(request, maxBytes) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
    throw new HttpError(415, "Content-Type must be application/json.");
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw new HttpError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value;
  } catch {
    throw new HttpError(400, "A valid JSON object is required.");
  }
}

function safeUpload(upload) {
  return {
    uploadId: upload.id,
    state: upload.state,
    expectedContentType: upload.expectedContentType,
    expectedSizeBytes: upload.expectedSizeBytes,
    expiresAt: upload.expiresAt,
    createdAt: upload.createdAt,
    updatedAt: upload.updatedAt,
    uploadedAt: upload.uploadedAt,
    processedAt: upload.processedAt,
    failureCode: upload.failureCode,
  };
}

function validateTusResult(result, upload) {
  if (!result || typeof result.endpoint !== "string" ||
      typeof result.metadata !== "object" || !result.metadata ||
      result.metadata.bucketName !== upload.stagingBucket ||
      result.metadata.objectName !== upload.stagingObjectKey ||
      result.metadata.contentType !== upload.expectedContentType ||
      result.authMode !== "supabase-user" ||
      !Number.isSafeInteger(result.maxUploadBytes) ||
      result.maxUploadBytes < upload.expectedSizeBytes || result.maxUploadBytes > 300 * 1024 * 1024 ||
      result.expiresAt !== upload.expiresAt) {
    throw new HttpError(503, "The resumable upload provider returned an invalid scoped upload configuration.");
  }
  let endpoint;
  try { endpoint = new URL(result.endpoint); } catch { throw new HttpError(503, "The resumable upload endpoint is invalid."); }
  if (endpoint.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(endpoint.hostname)) {
    throw new HttpError(503, "The resumable upload endpoint must use HTTPS.");
  }
  return {
    endpoint: endpoint.toString(),
    authMode: "supabase-user",
    metadata: {
      bucketName: result.metadata.bucketName,
      objectName: result.metadata.objectName,
      contentType: result.metadata.contentType,
      ...(result.metadata.cacheControl ? { cacheControl: result.metadata.cacheControl } : {}),
    },
    headers: {
      "Tus-Resumable": "1.0.0",
      "x-upsert": "false",
    },
    maxUploadBytes: result.maxUploadBytes,
    expiresAt: result.expiresAt,
  };
}

/**
 * Dependency-injected production Creator Library upload routes.
 * The caller must provide strict Supabase Auth verification, a PostgreSQL
 * repository, a TUS capability issuer and a server-side Storage verifier.
 * This module deliberately has no fixtures, in-memory business state, or
 * default/mock dependencies.
 */
export function createCreatorLibraryUploadHandler({
  verifyAccessToken,
  repository,
  tusUploads,
  storageVerifier,
  now = () => new Date(),
  uploadTtlMs = DEFAULT_TTL_MS,
  maxJsonBytes = DEFAULT_MAX_JSON_BYTES,
}) {
  if (typeof verifyAccessToken !== "function" ||
      !repository || typeof repository.createUploadSession !== "function" ||
      typeof repository.getUploadSession !== "function" ||
      typeof repository.markUploadComplete !== "function" ||
      typeof repository.enqueueProcessing !== "function" ||
      typeof repository.cancelUploadSession !== "function" ||
      !tusUploads || typeof tusUploads.createUpload !== "function" ||
      !storageVerifier || typeof storageVerifier.verifyStagingObject !== "function" ||
      typeof now !== "function" ||
      !Number.isSafeInteger(uploadTtlMs) || uploadTtlMs < 60_000 || uploadTtlMs > 60 * 60 * 1000 ||
      !Number.isSafeInteger(maxJsonBytes) || maxJsonBytes < 256 || maxJsonBytes > 64 * 1024) {
    throw new TypeError("Strict Auth, durable repository, scoped TUS issuer and Storage verifier dependencies are required.");
  }

  return async function handleCreatorLibraryUpload(request, response) {
    const url = new URL(request.url, "http://creator-library.invalid");
    const createMatch = /^\/api\/creators\/([^/]+)\/library\/uploads$/.exec(url.pathname);
    const uploadMatch = /^\/api\/creator-library\/uploads\/([^/]+)(?:\/(complete))?$/.exec(url.pathname);
    if (!(createMatch && request.method === "POST") &&
        !(uploadMatch && ((request.method === "GET" && !uploadMatch[2]) ||
          (request.method === "DELETE" && !uploadMatch[2]) ||
          (request.method === "POST" && uploadMatch[2] === "complete")))) return false;

    try {
      const token = readSupabaseBearerToken(request);
      if (!token) throw new HttpError(401, "A valid Supabase access token is required.");
      let actorId;
      try { actorId = await verifyAccessToken(token); }
      catch (error) {
        throw new HttpError(Number.isInteger(error?.status) ? error.status : 401,
          Number.isInteger(error?.status) && error.status === 503
            ? "Authentication verification is temporarily unavailable."
            : "Supabase access token is invalid or expired.");
      }
      if (!UUID.test(actorId || "")) throw new HttpError(401, "Authenticated user identity is invalid.");

      if (createMatch) {
        let creatorId;
        try { creatorId = decodeURIComponent(createMatch[1]); } catch { throw new HttpError(400, "Creator ID is invalid."); }
        if (!UUID.test(creatorId)) throw new HttpError(400, "Creator ID is invalid.");
        if (creatorId !== actorId) throw new HttpError(403, "Only the creator can upload to their own library.");

        const body = await readJson(request, maxJsonBytes);
        const allowed = new Set(["contentType", "sizeBytes", "sha256"]);
        if (Object.keys(body).some(key => !allowed.has(key)) ||
            !CONTENT_TYPES.has(body.contentType) ||
            !Number.isSafeInteger(body.sizeBytes) || body.sizeBytes < 1 ||
            (body.sha256 !== undefined && (typeof body.sha256 !== "string" || !SHA256.test(body.sha256)))) {
          throw new HttpError(400, "Upload metadata is invalid. Supply an allowed video type, positive byte size and optional SHA-256.");
        }
        const createdAt = now();
        if (!(createdAt instanceof Date) || !Number.isFinite(createdAt.getTime())) {
          throw new HttpError(503, "The upload service clock is unavailable.");
        }
        const createdAtIso = createdAt.toISOString();
        const expiresAt = new Date(createdAt.getTime() + uploadTtlMs).toISOString();
        const upload = await repository.createUploadSession({
          creatorId, createdBy: actorId, contentType: body.contentType,
          sizeBytes: body.sizeBytes, sha256: body.sha256 ?? null,
          expiresAt, now: createdAtIso,
        });
        const tus = validateTusResult(await tusUploads.createUpload({
          actorId, creatorId, uploadId: upload.id, bucketId: upload.stagingBucket,
          objectKey: upload.stagingObjectKey, contentType: upload.expectedContentType,
          sizeBytes: upload.expectedSizeBytes, expiresAt: upload.expiresAt,
        }), upload);
        send(response, 201, { upload: safeUpload(upload), tus });
        return true;
      }

      let uploadId;
      try { uploadId = decodeURIComponent(uploadMatch[1]); } catch { throw new HttpError(400, "Upload ID is invalid."); }
      if (!UUID.test(uploadId)) throw new HttpError(400, "Upload ID is invalid.");
      if (request.method === "DELETE") {
        const cancelled = await repository.cancelUploadSession({
          uploadId, creatorId: actorId, now: now().toISOString(),
        });
        if (!cancelled) throw new HttpError(404, "Upload session not found.");
        if (!cancelled.cleanupJob) {
          throw new HttpError(409, "Only an unprocessed upload can be cancelled.");
        }
        send(response, cancelled.cleanupJob.state === "completed" ? 200 : 202, {
          upload: { uploadId, state: cancelled.uploadState },
          cleanup: { jobId: cancelled.cleanupJob.id, state: cancelled.cleanupJob.state },
        });
        return true;
      }
      const upload = await repository.getUploadSession({ uploadId, creatorId: actorId, now: now().toISOString() });
      if (!upload) throw new HttpError(404, "Upload session not found.");
      if (request.method === "GET") {
        send(response, 200, { upload: safeUpload(upload) });
        return true;
      }

      if (upload.state === "processing" || upload.state === "processed") {
        send(response, 202, { upload: safeUpload(upload), processing: true });
        return true;
      }
      if (upload.state === "uploaded") {
        const queued = await repository.enqueueProcessing({ uploadId, creatorId: actorId, now: now().toISOString() });
        if (!queued) throw new HttpError(409, "Upload could not be queued from its current state.");
        send(response, 202, { upload: safeUpload(queued.upload), processing: true, jobId: queued.job.id });
        return true;
      }
      if (!["created", "uploading"].includes(upload.state)) {
        throw new HttpError(409, "Upload session is not eligible for completion.");
      }

      const observed = await storageVerifier.verifyStagingObject({
        creatorId: actorId,
        uploadSessionId: upload.id,
        bucketId: upload.stagingBucket,
        objectKey: upload.stagingObjectKey,
        expectedContentType: upload.expectedContentType,
        expectedSizeBytes: upload.expectedSizeBytes,
        expectedSha256: upload.expectedSha256,
      });
      if (!observed || observed.contentType !== upload.expectedContentType ||
          !Number.isSafeInteger(observed.actualSizeBytes) || observed.actualSizeBytes !== upload.expectedSizeBytes ||
          typeof observed.actualSha256 !== "string" || !SHA256.test(observed.actualSha256)) {
        throw new HttpError(422, "The uploaded object does not match the declared video metadata.");
      }
      const verified = await repository.markUploadComplete({
        uploadId, creatorId: actorId, uploadedAt: now().toISOString(),
        actualSizeBytes: observed.actualSizeBytes, actualSha256: observed.actualSha256,
      });
      if (!verified) throw new HttpError(409, "Upload verification did not match an active upload session.");
      const queued = await repository.enqueueProcessing({ uploadId, creatorId: actorId, now: now().toISOString() });
      if (!queued) throw new HttpError(409, "Verified upload could not be queued.");
      send(response, 202, { upload: safeUpload(queued.upload), processing: true, jobId: queued.job.id });
      return true;
    } catch (error) {
      const status = error instanceof HttpError ? error.status
        : Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
      const message = error instanceof HttpError ? error.message
        : status === 503 ? "Creator Library upload service is temporarily unavailable."
          : "Creator Library upload request failed.";
      send(response, status, { error: message });
      return true;
    }
  };
}
