import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryWorker } from "./worker.js";

const hyperdrive = {
  HYPERDRIVE: { connectionString: "postgres://test.invalid/db" },
};

function request(path, method = "GET") {
  return new Request("https://worker.test" + path, { method });
}

test("health check does not require a database connection", async () => {
  let connected = false;
  const worker = createCreatorLibraryWorker({
    createClient: () => ({
      connect: async () => { connected = true; },
      query: async () => ({ rows: [] }),
      end: async () => {},
    }),
  });

  const response = await worker.fetch(request("/healthz"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  assert.equal(connected, false);
});

test("readiness rejects a missing Hyperdrive binding", async () => {
  const worker = createCreatorLibraryWorker({
    createClient: () => { throw new Error("must not be called"); },
  });

  const response = await worker.fetch(request("/readyz"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, "hyperdrive_binding_missing");
});

test("readiness accepts only a non-superuser role that can assume gateway role", async () => {
  let ended = false;
  const worker = createCreatorLibraryWorker({
    createClient: () => ({
      connect: async () => {},
      query: async () => ({
        rows: [{
          database_user: "creator_library_login",
          is_superuser: false,
          bypasses_rls: false,
          can_assume_gateway_role: true,
        }],
      }),
      end: async () => { ended = true; },
    }),
  });

  const response = await worker.fetch(request("/readyz"), hyperdrive);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).role, "least_privilege");
  assert.equal(ended, true);
});

test("readiness rejects superuser or RLS-bypass database identities", async t => {
  for (const row of [
    { is_superuser: true, bypasses_rls: false, can_assume_gateway_role: true },
    { is_superuser: false, bypasses_rls: true, can_assume_gateway_role: true },
    { is_superuser: false, bypasses_rls: false, can_assume_gateway_role: false },
  ]) {
    await t.test(JSON.stringify(row), async () => {
      const worker = createCreatorLibraryWorker({
        createClient: () => ({
          connect: async () => {},
          query: async () => ({ rows: [{ database_user: "bad_role", ...row }] }),
          end: async () => {},
        }),
      });
      const response = await worker.fetch(request("/readyz"), hyperdrive);
      assert.equal(response.status, 503);
      assert.equal((await response.json()).reason, "database_role_not_least_privilege");
    });
  }
});

test("application routes remain closed until their ports are implemented", async () => {
  const worker = createCreatorLibraryWorker();
  const response = await worker.fetch(request("/api/creators/example/library/catalogue"), {});
  assert.equal(response.status, 501);
  assert.match((await response.json()).error, /not implemented/);
});
