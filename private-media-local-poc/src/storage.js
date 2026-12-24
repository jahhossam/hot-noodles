import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Readable } from "node:stream";

// Server-side adapter contract for the local mock.
// Product authorization code works with opaque object keys and never receives provider URLs.
export class MemoryStorageAdapter {
  #objects = new Map();
  #staging = new Map();

  constructor(seed = []) {
    for (const item of seed) {
      this.#objects.set(item.key, Buffer.from(item.bytes));
    }
  }

  getMetadata(key) {
    const bytes = this.#objects.get(key);
    if (!bytes) return null;
    return { size: bytes.length };
  }

  getStagingMetadata(key) {
    const bytes = this.#staging.get(key);
    return bytes ? { size: bytes.length } : null;
  }

  readRange(key, start, end) {
    const bytes = this.#objects.get(key);
    if (!bytes) throw new Error("Storage object not found.");
    return Buffer.from(bytes.subarray(start, end + 1));
  }

  createStagingObject(internalKey) {
    if (this.#objects.has(internalKey) || this.#staging.has(internalKey)) {
      throw new Error("Storage key already exists.");
    }
    this.#staging.set(internalKey, Buffer.alloc(0));
    return internalKey;
  }

  writeStagingObject(internalKey, bytes, maximumBytes, contentType = "application/octet-stream") {
    if (!this.#staging.has(internalKey)) throw new Error("Staging object not found.");
    const current = this.#staging.get(internalKey);
    const next = Buffer.concat([current, Buffer.from(bytes)]);
    if (next.length > maximumBytes) throw new Error("Staging size limit exceeded.");
    this.#staging.set(internalKey, next);
    return { size: next.length };
  }

  promoteStagingObject(internalKey, finalKey, expectedSize) {
    const bytes = this.#staging.get(internalKey);
    if (!bytes) throw new Error("Staging object not found.");
    if (bytes.length !== expectedSize) throw new Error("Staged size does not match expected size.");
    if (this.#objects.has(finalKey)) throw new Error("Final storage key already exists.");
    this.#objects.set(finalKey, Buffer.from(bytes));
    this.#staging.delete(internalKey);
    return { size: bytes.length };
  }

  deleteStagingObject(internalKey) {
    this.#staging.delete(internalKey);
  }

  deleteObject(internalKey) {
    this.#objects.delete(internalKey);
  }
}


// Hybrid local adapter: opaque object keys resolve to fixed fixture filenames;
// all other objects and every upload/staging operation remain in the memory adapter.
export class FileFixtureStorageAdapter {
  #memory;
  #directory;
  #files;

  constructor(memoryAdapter, { directory = null, objects = {} } = {}) {
    this.#memory = memoryAdapter;
    this.#directory = directory ? resolve(directory) : null;
    this.#files = new Map(Object.entries(objects));
    for (const filename of this.#files.values()) {
      if (filename === "." || filename === ".." || basename(filename) !== filename) {
        throw new Error("Fixture storage mappings must use fixed filenames, not paths.");
      }
    }
  }

  getMetadata(key) {
    return this.#memory.getMetadata(key);
  }

  getStagingMetadata(key) {
    return this.#memory.getStagingMetadata(key);
  }

  hashStagingObject(key, maximumBytes) {
    return this.#memory.hashStagingObject(key, maximumBytes);
  }

  readRange(key, start, end) {
    return this.#memory.readRange(key, start, end);
  }

  async getObjectMetadata(key) {
    const filename = this.#files.get(key);
    if (!filename || !this.#directory) return this.#memory.getMetadata(key);
    try {
      const metadata = await stat(join(this.#directory, filename));
      return metadata.isFile() ? { size: metadata.size } : null;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  createReadStream(key, { start, end, highWaterMark = 64 * 1024 } = {}) {
    const filename = this.#files.get(key);
    if (filename && this.#directory) {
      return createReadStream(join(this.#directory, filename), { start, end, highWaterMark });
    }
    const metadata = this.#memory.getMetadata(key);
    if (!metadata) throw new Error("Storage object not found.");
    return Readable.from([this.#memory.readRange(key, start, end)]);
  }

  createStagingObject(key) {
    return this.#memory.createStagingObject(key);
  }

  writeStagingObject(key, bytes, maximumBytes, contentType = "application/octet-stream") {
    return this.#memory.writeStagingObject(key, bytes, maximumBytes, contentType);
  }

  promoteStagingObject(key, finalKey, expectedSize) {
    return this.#memory.promoteStagingObject(key, finalKey, expectedSize);
  }

  deleteStagingObject(key) {
    return this.#memory.deleteStagingObject(key);
  }

  deleteObject(key) {
    return this.#memory.deleteObject(key);
  }
}
