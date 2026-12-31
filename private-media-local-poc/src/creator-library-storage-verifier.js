import { createHash } from "node:crypto";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createCreatorLibraryStorageTokenIssuer } from "./creator-library-storage-token-issuer.js";

const SHA256 = /^[a-f0-9]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function scopedError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function createDigestSink(maxBytes) {
  let size = 0;
  const hash = createHash("sha256");
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > maxBytes) {
        callback(scopedError(422, "creator_library_upload_too_large", "Staging object exceeds its declared upload size."));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const sink = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  return { meter, sink, facts: () => ({ actualSizeBytes: size, actualSha256: hash.digest("hex") }) };
}

/**
 * Streams an exact staging object through a bounded SHA-256 verifier.
 * It uses a short-lived read-only custom-role JWT, never service_role,
 * signed URLs, public objects, or browser-supplied object paths.
 */
export function createCreatorLibraryStorageVerifier({
  projectUrl = process.env.SUPABASE_URL,
  bucketId = "creator-library-staging",
  publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY,
  tokenIssuerOptions = {},
  fetchImpl = fetch,
  timeoutMs = 15 * 60 * 1000,
} = {}) {
  const base = new URL(projectUrl);
  const loopbackHttp = base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname);
  if (base.protocol !== "https:" && !loopbackHttp) throw new TypeError("Supabase Storage must use HTTPS outside loopback tests.");
  if (bucketId !== "creator-library-staging" ||
      typeof publishableKey !== "string" || !publishableKey.trim() ||
      typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30 * 60 * 1000) {
    throw new TypeError("Creator Library Storage verifier configuration is invalid.");
  }
  const issueToken = createCreatorLibraryStorageTokenIssuer({ ...tokenIssuerOptions, bucketId });

  return {
    async verifyStagingObject({
      bucketId: requestedBucket,
      objectKey,
      creatorId,
      uploadSessionId,
      expectedContentType,
      expectedSizeBytes,
      expectedSha256 = null,
      signal,
    }) {
      if (requestedBucket !== bucketId || !UUID.test(creatorId || "") ||
          !UUID.test(uploadSessionId || "") ||
          objectKey !== creatorId + "/" + uploadSessionId + "/source" ||
          !["video/mp4", "video/quicktime", "video/webm"].includes(expectedContentType) ||
          !Number.isSafeInteger(expectedSizeBytes) || expectedSizeBytes < 1 ||
          expectedSizeBytes > 300 * 1024 * 1024 ||
          (expectedSha256 !== null && !SHA256.test(expectedSha256 || ""))) {
        throw scopedError(400, "creator_library_storage_verification_scope_invalid", "Storage verification request is outside its upload session.");
      }

      const token = await issueToken({
        operation: "select",
        requestedBucketId: bucketId,
        creatorId,
        uploadSessionId,
        objectKey,
        expiresInSeconds: 60,
      });
      const url = new URL(
        "/storage/v1/object/" + encodeURIComponent(bucketId) + "/" +
        objectKey.split("/").map(encodeURIComponent).join("/"),
        base,
      );
      let response;
      try {
        response = await fetchImpl(url, {
          method: "GET",
          headers: {
            apikey: publishableKey,
            authorization: "Bearer " + token,
            accept: expectedContentType,
          },
          cache: "no-store",
          signal: signal ?? AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw scopedError(503, "creator_library_storage_unavailable", "Private Storage could not be reached.");
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw scopedError(response.status === 404 ? 422 : 503,
          "creator_library_storage_read_failed",
          "Private staging object could not be read (HTTP " + response.status + "): " + detail);
      }

      const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (contentType !== expectedContentType) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw scopedError(422, "creator_library_storage_mime_mismatch", "Staging object MIME type does not match the upload session.");
      }
      const contentLength = response.headers.get("content-length");
      if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) !== expectedSizeBytes)) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw scopedError(422, "creator_library_storage_size_mismatch", "Staging object size does not match the upload session.");
      }
      if (!response.body) throw scopedError(422, "creator_library_storage_body_missing", "Staging object response has no body.");

      const digest = createDigestSink(expectedSizeBytes);
      try {
        await pipeline(Readable.fromWeb(response.body), digest.meter, digest.sink, { signal: signal ?? AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        if (error?.status) throw error;
        throw scopedError(503, "creator_library_storage_stream_failed", "Private staging object could not be completely verified.");
      }
      const facts = digest.facts();
      if (facts.actualSizeBytes !== expectedSizeBytes ||
          (expectedSha256 && facts.actualSha256 !== expectedSha256.toLowerCase())) {
        throw scopedError(422, "creator_library_storage_integrity_mismatch", "Staging object size or checksum does not match the upload session.");
      }
      return { contentType, ...facts };
    },
  };
}
