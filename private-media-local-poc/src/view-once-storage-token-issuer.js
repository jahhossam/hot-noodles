import { createHmac, createPrivateKey, randomUUID, sign as cryptoSign } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_KEY = key => typeof key === "string" && key.length > 0 && !key.startsWith("/") &&
  key.split("/").every(part => part && part !== "." && part !== "..");

function normalizePrefix(value, name) {
  if (typeof value !== "string" || !value || value.startsWith("/") ||
      value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError(`${name} must be a normalized object-key prefix.`);
  }
  return value.endsWith("/") ? value : `${value}/`;
}

function loadSigner({ signingJwk, legacyJwtSecret }) {
  if (signingJwk && legacyJwtSecret) throw new TypeError("Configure exactly one Supabase JWT signing key.");
  if (signingJwk) {
    const jwk = typeof signingJwk === "string" ? JSON.parse(signingJwk) : signingJwk;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" || typeof jwk.kid !== "string" || !jwk.kid) {
      throw new TypeError("Storage worker signing JWK must be an imported ES256 P-256 private JWK with kid.");
    }
    const key = createPrivateKey({ key: jwk, format: "jwk" });
    return { algorithm: "ES256", kid: jwk.kid, sign: input =>
      cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) };
  }
  if (typeof legacyJwtSecret === "string" && legacyJwtSecret.length >= 32) {
    return { algorithm: "HS256", kid: null, sign: input =>
      createHmac("sha256", legacyJwtSecret).update(input).digest() };
  }
  throw new TypeError("Provide an imported ES256 private JWK; legacy HS256 requires an explicit 32-character-or-longer secret.");
}

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Mints <=60-second JWTs scoped to one operation and one exact Storage object. */
export function createViewOnceStorageTokenIssuer({
  signingJwk = process.env.SUPABASE_STORAGE_WORKER_SIGNING_JWK,
  legacyJwtSecret = process.env.SUPABASE_LEGACY_JWT_SECRET,
  bucketId = process.env.SUPABASE_STORAGE_BUCKET,
  subject = process.env.SUPABASE_STORAGE_WORKER_SUBJECT,
  quarantinePrefix = process.env.VIEW_ONCE_QUARANTINE_PREFIX,
  renditionPrefix = process.env.VIEW_ONCE_RENDITION_PREFIX,
  posterPrefix = process.env.VIEW_ONCE_POSTER_PREFIX,
  cleanupStagingPrefix = "staging/view-once",
  cleanupCoverPrefix = "staging/view-once-covers",
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (!/^[a-z0-9_-]{1,100}$/i.test(bucketId || "") || !UUID.test(subject || "")) {
    throw new TypeError("A configured private bucket ID and dedicated worker subject UUID are required.");
  }
  const prefixes = {
    quarantine: normalizePrefix(quarantinePrefix, "VIEW_ONCE_QUARANTINE_PREFIX"),
    rendition: normalizePrefix(renditionPrefix, "VIEW_ONCE_RENDITION_PREFIX"),
    poster: normalizePrefix(posterPrefix, "VIEW_ONCE_POSTER_PREFIX"),
  };
  if (new Set(Object.values(prefixes)).size !== 3) throw new TypeError("Quarantine, rendition and poster prefixes must be distinct.");
  const cleanupPrefixes = [normalizePrefix(cleanupStagingPrefix, "cleanupStagingPrefix"), normalizePrefix(cleanupCoverPrefix, "cleanupCoverPrefix")];
  if (new Set([...Object.values(prefixes), ...cleanupPrefixes]).size !== 5) throw new TypeError("Storage worker prefixes must be distinct.");
  const signer = loadSigner({ signingJwk, legacyJwtSecret });

  return async function issueStorageToken({ operation, bucketId: requestedBucket, objectKey, expiresInSeconds = 60, cleanupJobId, cleanupLeaseToken }) {
    if (requestedBucket !== bucketId || !SAFE_KEY(objectKey) ||
        !Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 60) {
      throw Object.assign(new Error("Storage token request is outside the configured scope."), { code: "storage_token_scope_denied" });
    }
    const isQuarantine = objectKey.startsWith(prefixes.quarantine);
    const isRendition = objectKey.startsWith(prefixes.rendition);
    const isPoster = objectKey.startsWith(prefixes.poster);
    const isCleanupKey = cleanupPrefixes.some(prefix => objectKey.startsWith(prefix));
    const cleanupScopeValid = UUID.test(cleanupJobId || "") && UUID.test(cleanupLeaseToken || "");
    const isCleanupDelete = operation === "delete" && isCleanupKey && cleanupScopeValid;
    const allowed = operation === "select"
      ? isQuarantine || isRendition || isPoster
      : operation === "insert" && (isRendition || isPoster) || isCleanupDelete;
    if (!allowed) throw Object.assign(new Error("Storage token request is outside the configured object prefixes or cleanup lease scope."), { code: "storage_token_scope_denied" });

    const issuedAt = now();
    if (!Number.isSafeInteger(issuedAt) || issuedAt < 1) throw new TypeError("Token issuer clock returned an invalid timestamp.");
    const header = { alg: signer.algorithm, typ: "JWT", ...(signer.kid ? { kid: signer.kid } : {}) };
    const payload = {
      role: isCleanupDelete ? "private_media_cleanup_storage_worker" : "private_media_storage_worker",
      sub: subject, iat: issuedAt, exp: issuedAt + expiresInSeconds, jti: randomUUID(),
      storage_operation: operation, storage_bucket: bucketId, storage_object_key: objectKey,
      ...(isCleanupDelete ? { cleanup_job_id: cleanupJobId, cleanup_lease_token: cleanupLeaseToken } : {}),
    };
    const signingInput = `${encode(header)}.${encode(payload)}`;
    return `${signingInput}.${signer.sign(signingInput).toString("base64url")}`;
  };
}
