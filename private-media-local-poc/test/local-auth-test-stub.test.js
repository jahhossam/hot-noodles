import test from "node:test";
import assert from "node:assert/strict";
import { createLocalAuthTestVerifier } from "../src/local-auth-test-stub.js";

const config = {
  ownerToken: "owner-local-test-token-0000000001",
  ownerId: "owner-1",
  viewerToken: "viewer-local-test-token-0000000002",
  viewerId: "member-1",
  secondViewerToken: "viewer-two-local-test-token-0003",
  secondViewerId: "member-2",
  nodeEnv: "test",
};

test("local test bearer tokens resolve only to their configured identities", async () => {
  const verify = createLocalAuthTestVerifier(config);
  assert.equal(await verify(config.ownerToken), config.ownerId);
  assert.equal(await verify(config.viewerToken), config.viewerId);
  assert.equal(await verify(config.secondViewerToken), config.secondViewerId);
  await assert.rejects(() => verify("attacker-controlled-token"), error => error.status === 401);
});

test("local Auth test adapter refuses production and incomplete identities", () => {
  assert.throws(() => createLocalAuthTestVerifier({ ...config, nodeEnv: "production" }), /only allowed when NODE_ENV=test/);
  assert.throws(() => createLocalAuthTestVerifier({ ...config, viewerToken: "short" }), /24-character token/);
  assert.throws(() => createLocalAuthTestVerifier({ ...config, secondViewerId: "member-1" }), /must be unique/);
});
