import { createHmac, createPrivateKey, randomUUID, sign as cryptoSign } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function signerFrom({ signingJwk, legacyJwtSecret }) {
  if (signingJwk && legacyJwtSecret) throw new TypeError("Configure exactly one delivery JWT signing key.");
  if (signingJwk) {
    const jwk = typeof signingJwk === "string" ? JSON.parse(signingJwk) : signingJwk;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" ||
        typeof jwk.kid !== "string" || !jwk.kid) {
      throw new TypeError("Delivery signing JWK must be an imported ES256 P-256 private JWK with kid.");
    }
    const key = createPrivateKey({ key: jwk, format: "jwk" });
    return {
      algorithm: "ES256", kid: jwk.kid,
      sign: input => cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }),
    };
  }
  if (typeof legacyJwtSecret === "string" && legacyJwtSecret.length >= 32) {
    return {
      algorithm: "HS256", kid: null,
      sign: input => createHmac("sha256", legacyJwtSecret).update(input).digest(),
    };
  }
  throw new TypeError("Provide a delivery ES256 private JWK or explicit 32-character legacy secret.");
}

/** Issues a short-lived JWT for one exact published-video object and viewer. */
export function createCreatorLibraryDeliveryTokenIssuer({
  signingJwk = process.env.SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK,
  legacyJwtSecret = process.env.SUPABASE_CREATOR_LIBRARY_DELIVERY_LEGACY_JWT_SECRET,
  subject = process.env.SUPABASE_CREATOR_LIBRARY_DELIVERY_SUBJECT,
  storageProjectRef = process.env.SUPABASE_PROJECT_REF,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (!UUID.test(subject || "") || !/^[a-z0-9][a-z0-9-]{4,62}$/.test(storageProjectRef || "") ||
      typeof now !== "function") {
    throw new TypeError("A dedicated delivery subject and valid Supabase project reference are required.");
  }
  const signer = signerFrom({ signingJwk, legacyJwtSecret });

  return async function issueDeliveryToken({
    viewerId, creatorId, assetId, uploadSessionId, objectKey, expiresInSeconds = 30,
  }) {
    const expectedKey = creatorId + "/" + uploadSessionId + "/video.mp4";
    if (!UUID.test(viewerId || "") || !UUID.test(creatorId || "") || !UUID.test(assetId || "") ||
        !UUID.test(uploadSessionId || "") || objectKey !== expectedKey ||
        !Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 30) {
      throw Object.assign(new Error("Creator Library delivery token request is outside its exact asset/viewer scope."), {
        code: "creator_library_delivery_token_scope_denied",
      });
    }
    const issuedAt = now();
    if (!Number.isSafeInteger(issuedAt) || issuedAt < 1) throw new TypeError("Delivery token clock is invalid.");
    const header = { alg: signer.algorithm, typ: "JWT", ...(signer.kid ? { kid: signer.kid } : {}) };
    const payload = {
      role: "private_media_creator_library_delivery_worker",
      sub: subject,
      iat: issuedAt,
      exp: issuedAt + expiresInSeconds,
      jti: randomUUID(),
      storage_operation: "select",
      storage_bucket: "creator-library-private",
      storage_object_key: objectKey,
      storage_project_ref: storageProjectRef,
      viewer_id: viewerId,
      creator_id: creatorId,
      creator_library_asset_id: assetId,
    };
    const signingInput = encode(header) + "." + encode(payload);
    return signingInput + "." + signer.sign(signingInput).toString("base64url");
  };
}
