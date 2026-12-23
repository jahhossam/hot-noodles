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

  writeStagingObject(internalKey, bytes, maximumBytes) {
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
