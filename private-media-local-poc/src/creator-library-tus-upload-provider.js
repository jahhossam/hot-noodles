/**
 * Creator Library direct-to-Storage TUS configuration.
 *
 * This adapter deliberately does not mint or return credentials. The browser
 * must attach the creator's current Supabase Auth access token to each TUS
 * request. Storage RLS checks the exact durable upload session on create,
 * PATCH, HEAD and completion. The TUS Location remains a bearer capability,
 * so clients must keep it private and discard it when the session expires.
 */
export function createCreatorLibraryTusUploadProvider({
  supabaseUrl = process.env.SUPABASE_URL,
  bucketId = "creator-library-staging",
  maxUploadBytes = 2 * 1024 * 1024 * 1024,
  now = () => Date.now(),
} = {}) {
  if (typeof supabaseUrl !== "string" || !supabaseUrl.trim()) {
    throw new TypeError("SUPABASE_URL is required for Creator Library TUS uploads.");
  }
  const base = new URL(supabaseUrl);
  const loopbackHttp = base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname);
  if (base.protocol !== "https:" && !loopbackHttp) {
    throw new TypeError("Creator Library Storage must use HTTPS outside loopback tests.");
  }
  if (!/^[a-z0-9_-]{1,100}$/i.test(bucketId) ||
      !Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1 ||
      maxUploadBytes > 2 * 1024 * 1024 * 1024 || typeof now !== "function") {
    throw new TypeError("Creator Library TUS bucket, byte limit or clock configuration is invalid.");
  }
  const endpoint = new URL("/storage/v1/upload/resumable", base).toString();

  return {
    async createUpload(input) {
      const {
        actorId, creatorId, uploadId, bucketId: requestedBucket,
        objectKey, contentType, sizeBytes, expiresAt,
      } = input ?? {};
      const parts = typeof objectKey === "string" ? objectKey.split("/") : [];
      if (!actorId || actorId !== creatorId ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId || "") ||
          requestedBucket !== bucketId ||
          objectKey !== creatorId + "/" + uploadId + "/source" ||
          parts.length !== 3 || parts.some(part => !part || part === "." || part === "..") ||
          !["video/mp4", "video/quicktime", "video/webm"].includes(contentType) ||
          !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > maxUploadBytes ||
          typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt)) ||
          Date.parse(expiresAt) <= now()) {
        throw Object.assign(new Error("Creator Library TUS request is outside the upload-session scope."), {
          code: "creator_library_tus_scope_invalid",
        });
      }
      return {
        endpoint,
        metadata: {
          bucketName: bucketId,
          objectName: objectKey,
          contentType,
          cacheControl: "3600",
        },
        headers: {
          "Tus-Resumable": "1.0.0",
          "x-upsert": "false",
        },
        expiresAt,
        authMode: "supabase-user",
        maxUploadBytes,
      };
    },
  };
}
