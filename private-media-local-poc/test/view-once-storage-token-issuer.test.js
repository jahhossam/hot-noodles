import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createHmac, verify } from "node:crypto";
import { createViewOnceStorageTokenIssuer } from "../src/view-once-storage-token-issuer.js";

const subject = "e7d9b4f2-8d4a-4f73-9f54-4d4a1d3c8b91";
const base = { bucketId:"private-media", subject, quarantinePrefix:"quarantine/view-once",
  renditionPrefix:"processed/view-once/renditions", posterPrefix:"processed/view-once/posters",
  now:() => 1800000000 };
const decode = token => {
  const [h,p,s] = token.split(".");
  return { header:JSON.parse(Buffer.from(h,"base64url")), payload:JSON.parse(Buffer.from(p,"base64url")),
    input:h+"."+p, signature:Buffer.from(s,"base64url") };
};
const makeJwk = () => {
  const {privateKey, publicKey} = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  return {jwk:{...privateKey.export({format:"jwk"}),kid:"test-es256-key"},publicKey};
};

test("mints ES256 claims scoped to one exact object and 60 seconds", async () => {
  const {jwk,publicKey} = makeJwk();
  const issue = createViewOnceStorageTokenIssuer({...base,signingJwk:jwk,legacyJwtSecret:undefined});
  const token = await issue({operation:"select",bucketId:base.bucketId,objectKey:"quarantine/view-once/a/source.mp4"});
  const t = decode(token);
  assert.equal(t.header.alg,"ES256");
  assert.equal(t.header.kid,"test-es256-key");
  assert.equal(t.payload.role,"private_media_storage_worker");
  assert.equal(t.payload.sub,subject);
  assert.equal(t.payload.exp-t.payload.iat,60);
  assert.equal(t.payload.storage_operation,"select");
  assert.equal(t.payload.storage_bucket,"private-media");
  assert.equal(t.payload.storage_object_key,"quarantine/view-once/a/source.mp4");
  assert.equal(verify("sha256",Buffer.from(t.input),{key:publicKey,dsaEncoding:"ieee-p1363"},t.signature),true);
});

test("supports legacy HS256 only when explicitly configured", async () => {
  const secret = "a-test-only-legacy-secret-with-more-than-32-bytes";
  const issue = createViewOnceStorageTokenIssuer({...base,signingJwk:undefined,legacyJwtSecret:secret});
  const t = decode(await issue({operation:"insert",bucketId:base.bucketId,objectKey:"processed/view-once/posters/a.jpg"}));
  assert.equal(t.header.alg,"HS256");
  assert.deepEqual(t.signature,createHmac("sha256",secret).update(t.input).digest());
});

test("allows source/output reads and output-only inserts", async () => {
  const {jwk} = makeJwk();
  const issue = createViewOnceStorageTokenIssuer({...base,signingJwk:jwk,legacyJwtSecret:undefined});
  await assert.doesNotReject(issue({operation:"select",bucketId:base.bucketId,objectKey:"quarantine/view-once/a/source.mp4"}));
  await assert.doesNotReject(issue({operation:"select",bucketId:base.bucketId,objectKey:"processed/view-once/renditions/a.mp4"}));
  await assert.doesNotReject(issue({operation:"insert",bucketId:base.bucketId,objectKey:"processed/view-once/posters/a.jpg"}));
  await assert.rejects(issue({operation:"insert",bucketId:base.bucketId,objectKey:"quarantine/view-once/a/source.mp4"}),{code:"storage_token_scope_denied"});
  await assert.rejects(issue({operation:"delete",bucketId:base.bucketId,objectKey:"processed/view-once/renditions/a.mp4"}),{code:"storage_token_scope_denied"});
  await assert.rejects(issue({operation:"select",bucketId:base.bucketId,objectKey:"other/a.mp4"}),{code:"storage_token_scope_denied"});
});

test("rejects bucket mismatch, traversal, excessive expiry and overlapping prefixes", async () => {
  const {jwk} = makeJwk();
  const issue = createViewOnceStorageTokenIssuer({...base,signingJwk:jwk,legacyJwtSecret:undefined});
  await assert.rejects(issue({operation:"select",bucketId:"other",objectKey:"quarantine/view-once/a.mp4"}),{code:"storage_token_scope_denied"});
  await assert.rejects(issue({operation:"select",bucketId:base.bucketId,objectKey:"quarantine/view-once/../a.mp4"}),{code:"storage_token_scope_denied"});
  await assert.rejects(issue({operation:"select",bucketId:base.bucketId,objectKey:"quarantine/view-once/a.mp4",expiresInSeconds:61}),{code:"storage_token_scope_denied"});
  assert.throws(() => createViewOnceStorageTokenIssuer({...base,signingJwk:jwk,legacyJwtSecret:undefined,posterPrefix:base.renditionPrefix}),/distinct/);
});

test("fails closed when signing key or worker identity is missing", () => {
  assert.throws(() => createViewOnceStorageTokenIssuer({...base,signingJwk:undefined,legacyJwtSecret:undefined}),/imported ES256 private JWK/);
  assert.throws(() => createViewOnceStorageTokenIssuer({...base,subject:"bad",signingJwk:undefined,legacyJwtSecret:"a-test-only-legacy-secret-with-more-than-32-bytes"}),/subject UUID/);
});

test("mints a separate cleanup Storage role token bound to one job, lease and staging key", async () => {
  const {jwk} = makeJwk();
  const issue = createViewOnceStorageTokenIssuer({...base,signingJwk:jwk,legacyJwtSecret:undefined});
  const jobId = "c5c4c27a-8b6a-4e6c-9a6e-8f2e2f6e8a21";
  const leaseToken = "bbd2c728-f3a1-44df-b22e-0a47d8a8b48f";
  const token = decode(await issue({
    operation:"delete",bucketId:base.bucketId,
    objectKey:"staging/view-once/"+jobId,
    cleanupJobId:jobId,cleanupLeaseToken:leaseToken,
  }));
  assert.equal(token.payload.role,"private_media_cleanup_storage_worker");
  assert.equal(token.payload.storage_operation,"delete");
  assert.equal(token.payload.storage_object_key,"staging/view-once/"+jobId);
  assert.equal(token.payload.cleanup_job_id,jobId);
  assert.equal(token.payload.cleanup_lease_token,leaseToken);
  await assert.rejects(issue({operation:"delete",bucketId:base.bucketId,objectKey:"staging/view-once/"+jobId}),{code:"storage_token_scope_denied"});
  await assert.rejects(issue({operation:"delete",bucketId:base.bucketId,objectKey:"private/view-once/"+jobId,cleanupJobId:jobId,cleanupLeaseToken:leaseToken}),{code:"storage_token_scope_denied"});
  await assert.rejects(issue({operation:"delete",bucketId:base.bucketId,objectKey:"staging/view-once/"+jobId,cleanupJobId:jobId,cleanupLeaseToken:"not-a-uuid"}),{code:"storage_token_scope_denied"});
});
