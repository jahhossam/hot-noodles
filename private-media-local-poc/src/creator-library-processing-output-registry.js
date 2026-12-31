import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const PROJECT_REF = /^[a-z0-9][a-z0-9-]{4,62}$/;

function normalizeOutput({ kind, creatorId, uploadSessionId, filePath, sizeBytes, sha256 }) {
  if (!UUID.test(creatorId || "") || !UUID.test(uploadSessionId || "") ||
      typeof filePath !== "string" || !filePath ||
      !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 ||
      !SHA256.test(sha256 || "")) throw new TypeError("Creator Library output metadata is invalid.");
  if (kind === "video") {
    if (sizeBytes > 220 * 1024 * 1024) throw new TypeError("Creator Library video output exceeds its verified limit.");
    return {
      id: randomUUID(), key: creatorId + "/" + uploadSessionId + "/video.mp4",
      mime: "video/mp4", sizeBytes, sha256: sha256.toLowerCase(),
    };
  }
  if (kind === "poster") {
    if (sizeBytes > 2 * 1024 * 1024) throw new TypeError("Creator Library poster output exceeds its verified limit.");
    return {
      id: randomUUID(), key: creatorId + "/" + uploadSessionId + "/poster.jpg",
      mime: "image/jpeg", sizeBytes, sha256: sha256.toLowerCase(),
    };
  }
  throw new TypeError("Creator Library output kind is not supported.");
}

/**
 * Uploads one deterministic output and registers it in public.media_objects.
 * All Storage and database writes use a short-lived exact-object processing JWT.
 */
export function createCreatorLibraryProcessingOutputRegistry({
  supabaseUrl,
  publishableKey,
  projectRef,
  issueToken,
  fetchImpl = fetch,
}) {
  if (!supabaseUrl || !publishableKey || !PROJECT_REF.test(projectRef || "") ||
      typeof issueToken !== "function" || typeof fetchImpl !== "function") {
    throw new TypeError("Creator Library processing output registry configuration is incomplete.");
  }
  const base = new URL(supabaseUrl);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) {
    throw new TypeError("Supabase URL must use HTTPS.");
  }
  const root = base.origin;

  async function request(url, options) {
    const response = await fetchImpl(url, { ...options, cache: "no-store" });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw Object.assign(new Error("Creator Library output request failed (" + response.status + "): " + detail.slice(0, 300)), {
        code: "creator_library_output_storage_failed",
        status: response.status,
      });
    }
    return response;
  }

  return {
    async registerOutput({ kind, creatorId, uploadSessionId, processingJobId, leaseToken, filePath, sizeBytes, sha256 }) {
      const output = normalizeOutput({ kind, creatorId, uploadSessionId, filePath, sizeBytes, sha256 });
      const common = {
        requestedBucketId: "creator-library-private",
        creatorId, uploadSessionId, processingJobId, leaseToken,
        objectKey: output.key, contentType: output.mime,
        expectedSizeBytes: output.sizeBytes, expectedSha256: output.sha256,
        storageProjectRef: projectRef, expiresInSeconds: 60,
      };
      const insertToken = await issueToken({ ...common, operation: "insert" });
      if (typeof insertToken !== "string" || !insertToken) throw new Error("Processing Storage token issuer returned no token.");
      const objectUrl = root + "/storage/v1/object/creator-library-private/" +
        output.key.split("/").map(encodeURIComponent).join("/");
      let uploaded = false;
      try {
        await request(objectUrl, {
          method: "POST",
          headers: {
            apikey: publishableKey,
            Authorization: "Bearer " + insertToken,
            "Content-Type": output.mime,
            "Content-Length": String(output.sizeBytes),
            "x-upsert": "false",
          },
          body: createReadStream(filePath),
          duplex: "half",
        });
        uploaded = true;
      } catch (error) {
        // A deterministic object may already exist after a worker retry. Never
        // overwrite it; verify its exact metadata before attempting idempotent DB registration.
        if (error.status !== 400 && error.status !== 409) throw error;
        const selectToken = await issueToken({ ...common, operation: "select" });
        const head = await request(root + "/storage/v1/object/authenticated/creator-library-private/" +
          output.key.split("/").map(encodeURIComponent).join("/"), {
          method: "HEAD",
          headers: { apikey: publishableKey, Authorization: "Bearer " + selectToken },
        });
        const existingSize = Number(head.headers.get("content-length"));
        const existingType = (head.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (existingSize !== output.sizeBytes || existingType !== output.mime) {
          throw Object.assign(new Error("Existing deterministic Creator Library output does not match verified bytes."), {
            code: "creator_library_output_conflict",
          });
        }
      }

      const registration = await request(root + "/rest/v1/rpc/register_creator_library_media_object", {
        method: "POST",
        headers: {
          apikey: publishableKey,
          Authorization: "Bearer " + insertToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_id: output.id,
          p_owner_id: creatorId,
          p_storage_project_ref: projectRef,
          p_object_key: output.key,
          p_mime_type: output.mime,
          p_size_bytes: output.sizeBytes,
          p_checksum_sha256: output.sha256,
        }),
      });
      const mediaId = await registration.json();
      if (!UUID.test(mediaId || "")) {
        throw Object.assign(new Error("Canonical media registry did not return a valid media ID."), {
          code: "creator_library_media_registration_invalid",
        });
      }
      return { mediaId, objectKey: output.key, contentType: output.mime, sizeBytes: output.sizeBytes, sha256: output.sha256, uploaded };
    },
  };
}
