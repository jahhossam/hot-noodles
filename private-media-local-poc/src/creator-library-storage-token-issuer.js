import { createHmac, createPrivateKey, randomUUID, sign as cryptoSign } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function loadSigner({ signingJwk, legacyJwtSecret }) {
  if (signingJwk && legacyJwtSecret) throw new TypeError("Configure exactly one Creator Library Storage JWT signing key.");
  if (signingJwk) {
    const jwk = typeof signingJwk === "string" ? JSON.parse(signingJwk) : signingJwk;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" || typeof jwk.kid !== "string" || !jwk.kid) {
      throw new TypeError("Creator Library Storage signing JWK must be an imported ES256 P-256 private JWK with kid.");
    }
    const key = createPrivateKey({ key: jwk, format: "jwk" });
    return {
      algorithm: "ES256",
      kid: jwk.kid,
      sign: input => cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }),
    };
  }
  if (typeof legacyJwtSecret === "string" && legacyJwtSecret.length >= 32) {
    return {
      algorithm: "HS256",
      kid: null,
      sign: input => createHmac("sha256", legacyJwtSecret).update(input).digest(),
    };
  }
  throw new TypeError("Provide an imported ES256 private JWK; legacy HS256 requires an explicit 32-character-or-longer secret.");
}

/** Issues <=60-second, exact-session, read-only Storage JWTs. */
export function createCreatorLibraryStorageTokenIssuer({
  signingJwk = process.env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SIGNING_JWK,
  legacyJwtSecret = process.env.SUPABASE_LEGACY_JWT_SECRET,
  bucketId = "creator-library-staging",
  subject = process.env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SUBJECT,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (bucketId !== "creator-library-staging" || !UUID.test(subject || "") || typeof now !== "function") {
    throw new TypeError("A dedicated Creator Library Storage worker subject and staging bucket are required.");
  }
  const signer = loadSigner({ signingJwk, legacyJwtSecret });

  return async function issueCreatorLibraryStorageToken({
    operation, requestedBucketId, creatorId, uploadSessionId, objectKey,
    expiresInSeconds = 60,
  }) {
    if (operation !== "select" || requestedBucketId !== bucketId ||
        !UUID.test(creatorId || "") || !UUID.test(uploadSessionId || "") ||
        objectKey !== creatorId + "/" + uploadSessionId + "/source" ||
        !Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 60) {
      throw Object.assign(new Error("Creator Library Storage token request is outside its exact-object read scope."), {
        code: "creator_library_storage_token_scope_denied",
      });
    }
    const issuedAt = now();
    if (!Number.isSafeInteger(issuedAt) || issuedAt < 1) throw new TypeError("Creator Library Storage token clock is invalid.");
    const header = { alg: signer.algorithm, typ: "JWT", ...(signer.kid ? { kid: signer.kid } : {}) };
    const payload = {
      role: "private_media_creator_library_storage_worker",
      sub: subject,
      iat: issuedAt,
      exp: issuedAt + expiresInSeconds,
      jti: randomUUID(),
      storage_operation: operation,
      storage_bucket: bucketId,
      storage_object_key: objectKey,
      creator_id: creatorId,
      creator_library_upload_session_id: uploadSessionId,
    };
    const signingInput = encode(header) + "." + encode(payload);
    return signingInput + "." + signer.sign(signingInput).toString("base64url");
  };
}

/** Issues <=60-second, exact-job, exact-object DELETE-only cleanup JWTs. */
export function createCreatorLibraryCleanupStorageTokenIssuer({
  signingJwk = process.env.SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SIGNING_JWK,
  legacyJwtSecret = process.env.SUPABASE_CREATOR_LIBRARY_CLEANUP_LEGACY_JWT_SECRET,
  bucketId = "creator-library-staging",
  subject = process.env.SUPABASE_CREATOR_LIBRARY_CLEANUP_WORKER_SUBJECT,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (bucketId !== "creator-library-staging" || !UUID.test(subject || "") || typeof now !== "function") {
    throw new TypeError("A dedicated Creator Library cleanup Storage worker subject and staging bucket are required.");
  }
  const signer = loadSigner({ signingJwk, legacyJwtSecret });

  return async function issueCreatorLibraryCleanupStorageToken({
    operation, requestedBucketId, creatorId, uploadSessionId, cleanupJobId,
    leaseToken, objectKey, expiresInSeconds = 60,
  }) {
    if (operation !== "delete" || requestedBucketId !== bucketId ||
        !UUID.test(creatorId || "") || !UUID.test(uploadSessionId || "") ||
        !UUID.test(cleanupJobId || "") || !UUID.test(leaseToken || "") ||
        objectKey !== creatorId + "/" + uploadSessionId + "/source" ||
        !Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 60) {
      throw Object.assign(new Error("Creator Library cleanup token request is outside its exact-job delete scope."), {
        code: "creator_library_cleanup_token_scope_denied",
      });
    }
    const issuedAt = now();
    if (!Number.isSafeInteger(issuedAt) || issuedAt < 1) throw new TypeError("Creator Library cleanup token clock is invalid.");
    const header = { alg: signer.algorithm, typ: "JWT", ...(signer.kid ? { kid: signer.kid } : {}) };
    const payload = {
      role: "private_media_creator_library_cleanup_worker",
      sub: subject,
      iat: issuedAt,
      exp: issuedAt + expiresInSeconds,
      jti: randomUUID(),
      storage_operation: operation,
      storage_bucket: bucketId,
      storage_object_key: objectKey,
      creator_id: creatorId,
      creator_library_upload_session_id: uploadSessionId,
      creator_library_cleanup_job_id: cleanupJobId,
      creator_library_cleanup_lease_token: leaseToken,
    };
    const signingInput = encode(header) + "." + encode(payload);
    return signingInput + "." + signer.sign(signingInput).toString("base64url");
  };
}

/** Issues <=60-second, exact-job Storage read/insert JWTs for Creator Library processing. */
export function createCreatorLibraryProcessingStorageTokenIssuer({
  signingJwk = process.env.SUPABASE_CREATOR_LIBRARY_PROCESSING_STORAGE_WORKER_SIGNING_JWK,
  legacyJwtSecret = process.env.SUPABASE_CREATOR_LIBRARY_PROCESSING_LEGACY_JWT_SECRET,
  subject = process.env.SUPABASE_CREATOR_LIBRARY_PROCESSING_STORAGE_WORKER_SUBJECT,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (!UUID.test(subject || "") || typeof now !== "function") {
    throw new TypeError("A dedicated Creator Library processing Storage worker subject is required.");
  }
  const signer = loadSigner({ signingJwk, legacyJwtSecret });

  return async function issueCreatorLibraryProcessingStorageToken({
    operation, requestedBucketId, creatorId, uploadSessionId, processingJobId,
    leaseToken, objectKey, contentType, expectedSizeBytes, expectedSha256,
    storageProjectRef = process.env.SUPABASE_PROJECT_REF, expiresInSeconds = 60,
  }) {
    const sourceKey = creatorId + "/" + uploadSessionId + "/source";
    const videoKey = creatorId + "/" + uploadSessionId + "/video.mp4";
    const posterKey = creatorId + "/" + uploadSessionId + "/poster.jpg";
    const isSourceRead = requestedBucketId === "creator-library-staging" &&
      operation === "select" && objectKey === sourceKey &&
      ["video/mp4", "video/quicktime", "video/webm"].includes(contentType) &&
      Number.isSafeInteger(expectedSizeBytes) && expectedSizeBytes >= 1 &&
      expectedSizeBytes <= 300 * 1024 * 1024;
    const isFinalVideo = requestedBucketId === "creator-library-private" &&
      objectKey === videoKey && contentType === "video/mp4" &&
      Number.isSafeInteger(expectedSizeBytes) && expectedSizeBytes >= 1 &&
      expectedSizeBytes <= 220 * 1024 * 1024;
    const isFinalPoster = requestedBucketId === "creator-library-private" &&
      objectKey === posterKey && contentType === "image/jpeg" &&
      Number.isSafeInteger(expectedSizeBytes) && expectedSizeBytes >= 1 &&
      expectedSizeBytes <= 2_000_000;
    const isFinalOperation = requestedBucketId === "creator-library-private" &&
      ["select", "insert"].includes(operation) && (isFinalVideo || isFinalPoster);
    if (!["select", "insert"].includes(operation) ||
        !UUID.test(creatorId || "") || !UUID.test(uploadSessionId || "") ||
        !UUID.test(processingJobId || "") || !UUID.test(leaseToken || "") ||
        !/^[a-z0-9][a-z0-9-]{4,62}$/.test(storageProjectRef || "") ||
        !SHA256.test(expectedSha256 || "") ||
        !(isSourceRead || isFinalOperation) ||
        !Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 60) {
      throw Object.assign(new Error("Creator Library processing Storage token request is outside its exact active-job scope."), {
        code: "creator_library_processing_storage_token_scope_denied",
      });
    }
    const issuedAt = now();
    if (!Number.isSafeInteger(issuedAt) || issuedAt < 1) {
      throw new TypeError("Creator Library processing Storage token clock is invalid.");
    }
    const header = { alg: signer.algorithm, typ: "JWT", ...(signer.kid ? { kid: signer.kid } : {}) };
    const payload = {
      role: "private_media_creator_library_processing_storage_worker",
      sub: subject,
      iat: issuedAt,
      exp: issuedAt + expiresInSeconds,
      jti: randomUUID(),
      storage_operation: operation,
      storage_bucket: requestedBucketId,
      storage_object_key: objectKey,
      storage_content_type: contentType,
      storage_expected_size_bytes: String(expectedSizeBytes),
      storage_expected_sha256: expectedSha256,
      storage_project_ref: storageProjectRef,
      creator_id: creatorId,
      creator_library_upload_session_id: uploadSessionId,
      creator_library_processing_job_id: processingJobId,
      creator_library_processing_lease_token: leaseToken,
    };
    const signingInput = encode(header) + "." + encode(payload);
    return signingInput + "." + signer.sign(signingInput).toString("base64url");
  };
}
