import { createCreatorLibraryCleanupStorageTokenIssuer } from "./creator-library-storage-token-issuer.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Deletes one cancelled/expired staging object through Supabase Storage.
 * The bearer is a <=60-second cleanup-job/lease-scoped JWT, never service_role.
 */
export function createCreatorLibraryStorageCleanup({
  projectUrl,
  bucketId = "creator-library-staging",
  publishableKey,
  tokenIssuer,
  tokenIssuerOptions,
  fetchImpl = fetch,
} = {}) {
  let base;
  try { base = new URL(projectUrl); } catch { throw new TypeError("A valid Supabase project URL is required."); }
  const local = base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname);
  if ((base.protocol !== "https:" && !local) || bucketId !== "creator-library-staging" ||
      typeof publishableKey !== "string" || !publishableKey ||
      typeof fetchImpl !== "function") {
    throw new TypeError("HTTPS Supabase Storage, the private staging bucket, publishable key and fetch implementation are required.");
  }
  const issueToken = tokenIssuer ?? createCreatorLibraryCleanupStorageTokenIssuer({
    ...tokenIssuerOptions, bucketId,
  });
  if (typeof issueToken !== "function") throw new TypeError("A scoped cleanup Storage token issuer is required.");

  return {
    async deleteStagingObject({ cleanupJob }) {
      if (!cleanupJob || !UUID.test(cleanupJob.id || "") ||
          !UUID.test(cleanupJob.uploadSessionId || "") ||
          !UUID.test(cleanupJob.creatorId || "") ||
          !UUID.test(cleanupJob.leaseToken || "") ||
          cleanupJob.state !== "processing" ||
          cleanupJob.stagingBucket !== bucketId ||
          cleanupJob.stagingObjectKey !== cleanupJob.creatorId + "/" + cleanupJob.uploadSessionId + "/source") {
        throw Object.assign(new Error("Cleanup job is not a valid exact-object live lease."), {
          code: "creator_library_cleanup_scope_denied",
        });
      }
      const token = await issueToken({
        operation: "delete",
        requestedBucketId: bucketId,
        creatorId: cleanupJob.creatorId,
        uploadSessionId: cleanupJob.uploadSessionId,
        cleanupJobId: cleanupJob.id,
        leaseToken: cleanupJob.leaseToken,
        objectKey: cleanupJob.stagingObjectKey,
        expiresInSeconds: 60,
      });
      const objectPath = cleanupJob.stagingObjectKey.split("/").map(encodeURIComponent).join("/");
      const url = new URL("/storage/v1/object/" + encodeURIComponent(bucketId) + "/" + objectPath, base);
      const response = await fetchImpl(url, {
        method: "DELETE",
        headers: {
          apikey: publishableKey,
          Authorization: "Bearer " + token,
        },
        cache: "no-store",
        redirect: "error",
      });
      if (response.status === 404) return { deleted: false, alreadyAbsent: true };
      if (!response.ok) {
        throw Object.assign(new Error("Supabase Storage rejected the exact-object cleanup request."), {
          code: "creator_library_storage_delete_failed",
          status: response.status >= 500 ? 503 : 502,
        });
      }
      return { deleted: true, alreadyAbsent: false };
    },
  };
}
