import { createHash } from "node:crypto";
import { Readable } from "node:stream";

function encodeObjectPath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") ||
      value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Storage object key must be a normalized relative path.");
  }
  return value.split("/").map(encodeURIComponent).join("/");
}

export class SupabaseStorageAdapter {
  #base;
  #bucket;
  #key;
  #fetch;

  constructor({ supabaseUrl, secretKey, bucket, fetchImpl = fetch }) {
    if (!supabaseUrl || !secretKey || !bucket) {
      throw new Error("SUPABASE_URL, SUPABASE_STORAGE_SECRET_KEY and SUPABASE_STORAGE_BUCKET are required.");
    }
    const base = new URL(supabaseUrl);
    if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) {
      throw new Error("Supabase Storage URL must use HTTPS.");
    }
    this.#base = base.origin + "/storage/v1/object";
    this.#bucket = bucket;
    this.#key = secretKey;
    this.#fetch = fetchImpl;
  }

  #url(key, authenticated = true) {
    return this.#base + (authenticated ? "/authenticated/" : "/") + encodeURIComponent(this.#bucket) + "/" + encodeObjectPath(key);
  }

  #headers(extra = {}) {
    return { apikey: this.#key, Authorization: "Bearer " + this.#key, ...extra };
  }

  createStagingObject(key) {
    encodeObjectPath(key);
  }

  async writeStagingObject(key, bytes, maximumBytes, contentType = "application/octet-stream") {
    encodeObjectPath(key);
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maximumBytes) {
      throw new Error("Staging upload size is invalid.");
    }
    await this.uploadFile(key, bytes, contentType);
    return { size: bytes.length };
  }

  async promoteStagingObject(sourceKey, destinationKey, expectedSize) {
    encodeObjectPath(sourceKey);
    encodeObjectPath(destinationKey);
    let response = null;
    let transportError = null;
    try {
      response = await this.#fetch(this.#base + "/move", {
        method: "POST",
        headers: this.#headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          bucketId: this.#bucket,
          sourceKey,
          destinationKey,
        }),
        cache: "no-store",
      });
    } catch (error) {
      transportError = error;
    }

    if (transportError || !response?.ok) {
      const detail = response ? await response.text().catch(() => "") : transportError?.message || "network failure";
      const existing = await this.getObjectMetadata(destinationKey).catch(() => null);
      if (existing && existing.size === expectedSize) return existing;
      throw new Error("Supabase Storage promotion failed" +
        (response ? " (" + response.status + ")" : "") + ": " + detail.slice(0, 500));
    }

    const metadata = await this.getObjectMetadata(destinationKey);
    if (!metadata || metadata.size !== expectedSize) {
      await this.deleteObject(destinationKey).catch(() => {});
      throw new Error("Promoted Supabase Storage object size did not match the expected size.");
    }
    return metadata;
  }

  async deleteStagingObject(key) {
    return this.deleteObject(key);
  }

  async getMetadata(key) {
    return this.getObjectMetadata(key);
  }

  async readRange(key, start, end) {
    encodeObjectPath(key);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      throw new Error("Storage byte range is invalid.");
    }
    const response = await this.#fetch(this.#url(key), {
      method: "GET",
      headers: this.#headers({ Range: "bytes=" + start + "-" + end }),
      cache: "no-store",
    });
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Supabase Storage range read returned unexpected status " + response.status + ".");
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async uploadFile(key, bytes, contentType = "application/octet-stream") {
    const response = await this.#fetch(this.#url(key, false), {
      method: "POST",
      headers: this.#headers({ "Content-Type": contentType, "x-upsert": "false" }),
      body: bytes,
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Supabase Storage upload failed (" + response.status + "): " + (await response.text()).slice(0, 500));
  }

  async deleteObject(key) {
    const response = await this.#fetch(this.#url(key, false), {
      method: "DELETE",
      headers: this.#headers(),
      cache: "no-store",
    });
    if (!response.ok && response.status !== 404) {
      const detail = await response.text().catch(() => "");
      if (response.status === 400 && /object not found|not found/i.test(detail)) return;
      throw new Error("Supabase Storage delete failed (" + response.status + "): " + detail.slice(0, 300));
    }
  }

  async getStagingMetadata(key) {
    return this.getObjectMetadata(key);
  }

  async hashStagingObject(key, maximumBytes) {
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
      throw new TypeError("A positive staging checksum limit is required.");
    }
    const stream = await this.createReadStream(key, { highWaterMark: 64 * 1024 });
    const digest = createHash("sha256");
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > maximumBytes) {
        stream.destroy();
        throw new Error("Staging object exceeds the configured limit.");
      }
      digest.update(chunk);
    }
    return { size, sha256: digest.digest("hex") };
  }

  async getObjectMetadata(key) {
    const response = await this.#fetch(this.#url(key), {
      method: "HEAD",
      headers: this.#headers(),
      cache: "no-store",
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      const detail = await response.text();
      if (response.status === 400 && (!detail.trim() || /object not found|not found/i.test(detail))) return null;
      throw new Error("Supabase Storage metadata request failed (" + response.status + "): " + detail.slice(0, 300));
    }
    const size = Number(response.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Supabase Storage did not return a valid Content-Length.");
    return { size, contentType: response.headers.get("content-type") || "application/octet-stream" };
  }

  async createReadStream(key, { start, end, partial = false, highWaterMark = 64 * 1024 } = {}) {
    const controller = new AbortController();
    const headers = this.#headers();
    if (partial && Number.isSafeInteger(start) && Number.isSafeInteger(end)) {
      headers.Range = "bytes=" + start + "-" + end;
    }
    let response;
    try {
      response = await this.#fetch(this.#url(key), {
        method: "GET",
        headers,
        signal: controller.signal,
        cache: "no-store",
      });
    } catch (error) {
      controller.abort();
      throw error;
    }
    const expectedPartial = partial;
    if (response.status !== (expectedPartial ? 206 : 200) || !response.body) {
      const status = response.status;
      await response.body?.cancel().catch(() => {});
      controller.abort();
      throw new Error("Supabase Storage stream returned unexpected status " + status + ".");
    }
    const stream = Readable.fromWeb(response.body, { highWaterMark });
    stream.once("close", () => controller.abort());
    stream.once("error", () => controller.abort());
    return stream;
  }
}
