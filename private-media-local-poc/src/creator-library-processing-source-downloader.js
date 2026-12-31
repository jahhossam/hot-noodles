import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const PROJECT_REF = /^[a-z0-9][a-z0-9-]{4,62}$/;

export function createCreatorLibraryProcessingSourceDownloader({
  supabaseUrl,
  publishableKey,
  projectRef,
  issueToken,
  fetchImpl = fetch,
  maxSourceBytes = 300 * 1024 * 1024,
}) {
  if (!supabaseUrl || !publishableKey || !PROJECT_REF.test(projectRef || "") ||
      typeof issueToken !== "function" || typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1) {
    throw new TypeError("Creator Library source downloader configuration is incomplete.");
  }
  const base = new URL(supabaseUrl);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) {
    throw new TypeError("Supabase URL must use HTTPS.");
  }

  return async function downloadSource({ input, destinationPath, jobId, leaseToken, signal }) {
    if (!input || !UUID.test(input.creatorId || "") || !UUID.test(input.sessionId || "") ||
        !UUID.test(jobId || "") || !UUID.test(leaseToken || "") ||
        input.stagingBucket !== "creator-library-staging" ||
        input.stagingObjectKey !== input.creatorId + "/" + input.sessionId + "/source" ||
        !Number.isSafeInteger(input.expectedSizeBytes) || input.expectedSizeBytes < 1 ||
        input.expectedSizeBytes > maxSourceBytes || !SHA256.test(input.expectedSha256 || "") ||
        typeof destinationPath !== "string" || !destinationPath) {
      throw Object.assign(new Error("Creator Library processing source metadata is invalid."), {
        code: "processing_source_metadata_invalid",
      });
    }
    if (signal?.aborted) throw Object.assign(new Error("Processing was aborted."), { code: "lease_lost" });

    const token = await issueToken({
      operation: "select",
      requestedBucketId: "creator-library-staging",
      creatorId: input.creatorId,
      uploadSessionId: input.sessionId,
      processingJobId: jobId,
      leaseToken,
      objectKey: input.stagingObjectKey,
      contentType: input.contentType,
      expectedSizeBytes: input.expectedSizeBytes,
      expectedSha256: input.expectedSha256,
      storageProjectRef: projectRef,
      expiresInSeconds: 60,
    });
    if (typeof token !== "string" || !token) throw new Error("Processing Storage token issuer returned no token.");

    const key = input.stagingObjectKey.split("/").map(encodeURIComponent).join("/");
    const response = await fetchImpl(base.origin + "/storage/v1/object/authenticated/creator-library-staging/" + key, {
      method: "GET",
      headers: { apikey: publishableKey, Authorization: "Bearer " + token },
      signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(new Error("Private Creator Library source could not be read (" + response.status + ")."), {
        code: response.status === 401 || response.status === 403
          ? "processing_source_access_denied" : "processing_source_unavailable",
      });
    }

    const digest = createHash("sha256");
    let sizeBytes = 0;
    const verifier = new Transform({
      transform(chunk, _encoding, callback) {
        sizeBytes += chunk.length;
        if (sizeBytes > input.expectedSizeBytes || sizeBytes > maxSourceBytes) {
          callback(Object.assign(new Error("Creator Library source exceeds its verified byte limit."), {
            code: "processing_source_size_mismatch",
          }));
          return;
        }
        digest.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(response.body, verifier, createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }), { signal });
    } catch (error) {
      throw Object.assign(new Error("Creator Library source transfer or verification failed."), {
        code: error?.code === "ABORT_ERR" ? "lease_lost" :
          error?.code === "processing_source_size_mismatch" ? error.code : "processing_source_transfer_failed",
      });
    }
    const sha256 = digest.digest("hex");
    if (sizeBytes !== input.expectedSizeBytes || sha256 !== input.expectedSha256.toLowerCase()) {
      throw Object.assign(new Error("Creator Library source bytes do not match the server-verified upload digest."), {
        code: "processing_source_checksum_mismatch",
      });
    }
    return { sizeBytes, sha256 };
  };
}
