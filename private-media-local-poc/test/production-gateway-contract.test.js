import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = resolve(here, "../../react/src/lib/viewOnceApi.js");
const gatewayPath = resolve(here, "../src/server.js");

test("React View Once API and gateway retain the same route families", async () => {
  const [client, gatewaySource] = await Promise.all([
    readFile(clientPath, "utf8"),
    readFile(gatewayPath, "utf8"),
  ]);
  const gateway = gatewaySource.replaceAll("\\/", "/");

  const contracts = [
    { name: "upload creation", client: "createUpload: body => request('/api/uploads'", gateway: "/api/uploads" },
    { name: "upload completion", client: "'/complete'", gateway: "/complete" },
    { name: "rights attestation", client: "'/attest-rights'", gateway: "/attest-rights" },
    { name: "upload finalization", client: "finalize: sessionId => request('/api/uploads/'", gateway: "/finalize" },
    { name: "asset validation", client: "validate: assetId => request('/api/assets/'", gateway: "/validate" },
    { name: "asset publication", client: "publish: assetId => request('/api/assets/'", gateway: "/publish" },
    { name: "View Once rail", client: "rail: ({ signal } = {}) => request('/api/view-once/rail'", gateway: "/api/view-once/rail" },
    { name: "View Once claim", client: "'/claim'", gateway: "/claim" },
    { name: "View Once replies", client: "'/replies'", gateway: "/replies" },
    { name: "private View Once media", client: "'/media/view-once/'", gateway: "/media/view-once/" },
    { name: "moderator queue", client: "moderationQueue: () => request('/api/moderation/view-once/queue')", gateway: "/api/moderation/view-once/queue" },
    { name: "moderator preview", client: "'/api/moderation/view-once/'", gateway: "/api/moderation/view-once/" },
  ];

  for (const contract of contracts) {
    assert.ok(client.includes(contract.client), `React client is missing the ${contract.name} contract.`);
    assert.ok(gateway.includes(contract.gateway), `Gateway is missing the ${contract.name} route family.`);
  }
});

test("React View Once client keeps private gateway requests authenticated and non-cacheable", async () => {
  const client = await readFile(clientPath, "utf8");
  assert.match(client, /Authorization:\\s*'Bearer '\\s*\\+\\s*session\\.access_token/);
  assert.match(client, /credentials:\\s*'include'/);
  assert.match(client, /cache:\\s*'no-store'/);
  assert.match(client, /VITE_PRIVATE_MEDIA_GATEWAY_URL/);
});
