import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { stat, unlink } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createViewOnceStorageTokenIssuer } from "./view-once-storage-token-issuer.js";

const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_EXISTING_OBJECT_BYTES = 50 * 1024 * 1024;
const SAFE_KEY = key => typeof key === "string" && key.length > 0 && !key.startsWith("/") &&
  key.split("/").every(part => part && part !== "." && part !== "..");

function storageError(status) {
  const error = new Error("Supabase Storage request failed.");
  error.code = `storage_http_${status}`;
  return error;
}

function digestStream(maxBytes) {
  let size = 0;
  const hash = createHash("sha256");
  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > maxBytes) return callback(Object.assign(new Error("Storage object exceeds configured limit."), { code: "storage_object_too_large" }));
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  stream.facts = () => ({ size, sha256: hash.digest("hex") });
  return stream;
}

/**
 * Minimal private-bucket adapter. tokenProvider must mint a short-lived
 * private_media_storage_worker JWT for one read/insert, or a lease-bound cleanup
 * JWT for one exact staging-object deletion. No service-role key, list, or signed URL.
 */
export function createSupabaseViewOnceStorage({
  projectUrl, bucketId, publishableKey, tokenProvider, fetchImpl = fetch,
}) {
  const base = new URL(projectUrl);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) {
    throw new TypeError("Supabase Storage must use HTTPS.");
  }
  if (!/^[a-z0-9_-]{1,100}$/i.test(bucketId || "") ||
      typeof publishableKey !== "string" || !publishableKey.trim() ||
      typeof tokenProvider !== "function" || typeof fetchImpl !== "function") {
    throw new TypeError("Storage URL, bucket, publishable key and scoped token provider are required.");
  }

  function objectUrl(key) {
    if (!SAFE_KEY(key)) throw Object.assign(new Error("Invalid private object key."), { code: "worker_storage_key_invalid" });
    const encoded = key.split("/").map(encodeURIComponent).join("/");
    return new URL(`/storage/v1/object/${encodeURIComponent(bucketId)}/${encoded}`, base).toString();
  }

  async function request(operation, key, init = {}, cleanupScope = {}) {
    const url = objectUrl(key);
    const jwt = await tokenProvider({ operation, bucketId, objectKey: key, expiresInSeconds: 60, ...cleanupScope });
    if (typeof jwt !== "string" || jwt.split(".").length !== 3) {
      throw Object.assign(new Error("Scoped Storage token provider returned an invalid JWT."), { code: "storage_token_invalid" });
    }
    return fetchImpl(url, {
      ...init,
      headers: {
        ...init.headers,
        apikey: publishableKey,
        authorization: `Bearer ${jwt}`,
      },
    });
  }

  async function verifyExisting(key, expectedSize, expectedSha256, maxBytes) {
    const response = await request("select", key, { method: "GET" });
    if (!response.ok) {
      if (response.status === 404) return false;
      throw storageError(response.status);
    }
    const digest = digestStream(maxBytes);
    await pipeline(Readable.fromWeb(response.body), digest);
    const facts = digest.facts();
    if (facts.size !== expectedSize || facts.sha256 !== expectedSha256.toLowerCase()) {
      throw Object.assign(new Error("Existing deterministic Storage object does not match the expected bytes."), { code: "storage_idempotency_conflict" });
    }
    return true;
  }

  return {
    async deleteStagingObject(key, { cleanupJobId, leaseToken } = {}) {
      if (!(key.startsWith("staging/view-once/") || key.startsWith("staging/view-once-covers/")) ||
          typeof cleanupJobId !== "string" || typeof leaseToken !== "string") {
        throw Object.assign(new Error("A staging key and active cleanup lease are required."), { code: "worker_cleanup_scope_invalid" });
      }
      const response = await request("delete", key, { method: "DELETE" }, {
        cleanupJobId, cleanupLeaseToken: leaseToken,
      });
      if (response.ok || response.status === 404) return { deleted: response.ok, alreadyAbsent: response.status === 404 };
      if (response.status === 400) {
        const body = await response.text().catch(() => "");
        if (/object\s+not\s+found|object\s+does\s+not\s+exist/i.test(body)) return { deleted: false, alreadyAbsent: true };
      }
      throw storageError(response.status);
    },

    async downloadToFile(key, targetPath, { mode = 0o600, maxBytes, signal } = {}) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("A positive download byte limit is required.");
      const response = await request("select", key, { method: "GET", signal });
      if (!response.ok) throw storageError(response.status);
      const digest = digestStream(maxBytes);
      try {
        await pipeline(Readable.fromWeb(response.body), digest, createWriteStream(targetPath, { flags: "wx", mode }), { signal });
        return digest.facts();
      } catch (error) {
        await unlink(targetPath).catch(() => {});
        throw error;
      }
    },

    async openRead(key, { range, signal } = {}) {
      if (!key.startsWith("private/view-once-processed/") &&
          !key.startsWith("private/view-once-posters/")) {
        throw Object.assign(new Error("Moderator preview is restricted to processed View Once media."), {
          code: "moderation_preview_scope_denied",
        });
      }
      const headers = {};
      if (range !== undefined) {
        if (typeof range !== "string" || !/^bytes=\\d*-\\d*(?:,bytes=\\d*-\\d*)?$/.test(range) ||
            range.includes(",")) {
          throw Object.assign(new Error("Only one valid byte range is supported."), { code: "moderation_preview_range_invalid" });
        }
        headers.range = range;
      }
      const response = await request("select", key, { method: "GET", headers, signal });
      if (response.status !== 200 && response.status !== 206) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw storageError(response.status);
      }
      return {
        status: response.status,
        contentType: response.headers.get("content-type"),
        contentLength: response.headers.get("content-length"),
        contentRange: response.headers.get("content-range"),
        acceptRanges: response.headers.get("accept-ranges") || "bytes",
        body: response.body ? Readable.fromWeb(response.body) : Readable.from([]),
      };
    },

    async putFileIdempotent({ key, filePath, contentType, expectedSize, expectedSha256, signal }) {
      if (!SAFE_KEY(key) || !Number.isSafeInteger(expectedSize) || expectedSize < 1 ||
          !SHA256.test(expectedSha256 || "") || !["video/mp4", "image/jpeg"].includes(contentType)) {
        throw Object.assign(new Error("Invalid deterministic Storage output metadata."), { code: "worker_storage_output_invalid" });
      }
      const maxBytes = contentType === "image/jpeg" ? 2 * 1024 * 1024 : MAX_EXISTING_OBJECT_BYTES;
      const existing = await verifyExisting(key, expectedSize, expectedSha256, maxBytes);
      if (existing) return { existing: true };

      const info = await stat(filePath);
      if (!info.isFile() || info.size !== expectedSize) {
        throw Object.assign(new Error("Local output size changed before upload."), { code: "worker_storage_output_changed" });
      }
      const response = await request("insert", key, {
        method: "POST",
        signal,
        duplex: "half",
        headers: {
          "content-type": contentType,
          "content-length": String(info.size),
          "x-upsert": "false",
        },
        body: createReadStream(filePath),
      });
      if (response.ok) return { existing: false };
      if (response.status === 409) {
        if (await verifyExisting(key, expectedSize, expectedSha256, maxBytes)) return { existing: true };
        throw Object.assign(new Error("Storage object conflict could not be reconciled."), { code: "storage_idempotency_conflict" });
      }
      throw storageError(response.status);
    },
  };
}


/** Compose the production HTTP adapter with its server-side, exact-object JWT issuer. */
export function createConfiguredSupabaseViewOnceStorage({
  projectUrl = process.env.SUPABASE_URL,
  bucketId = process.env.SUPABASE_STORAGE_BUCKET,
  publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY,
  tokenIssuerOptions = {},
  fetchImpl = fetch,
} = {}) {
  const tokenProvider = createViewOnceStorageTokenIssuer({ bucketId, ...tokenIssuerOptions });
  return createSupabaseViewOnceStorage({ projectUrl, bucketId, publishableKey, tokenProvider, fetchImpl });
}
