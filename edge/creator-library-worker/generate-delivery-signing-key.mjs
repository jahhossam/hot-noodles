#!/usr/bin/env node
import { generateKeyPairSync, randomUUID } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateJwk = privateKey.export({ format: "jwk" });
privateJwk.kid = randomUUID();
const { d: _privateScalar, ...publicJwk } = privateJwk;

process.stdout.write(JSON.stringify({
  private_jwk_for_cloudflare_and_supabase_import: privateJwk,
  public_jwk_for_verification_reference: publicJwk,
}, null, 2) + "\n");
