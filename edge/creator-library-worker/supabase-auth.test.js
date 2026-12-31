import test from "node:test";
import assert from "node:assert/strict";
import { createSupabaseAuthVerifier, readSupabaseBearerToken } from "./supabase-auth.js";

const userId = "123e4567-e89b-42d3-a456-426614174000";
const token = "a".repeat(32);

test("bearer token parser accepts a single valid bearer token", () => {
  assert.equal(readSupabaseBearerToken(new Request("https://worker.test", {
    headers: { Authorization: "Bearer " + token },
  })), token);
  assert.equal(readSupabaseBearerToken(new Request("https://worker.test")), null);
  assert.equal(readSupabaseBearerToken(new Request("https://worker.test", {
    headers: { Authorization: "Bearer bad token" },
  })), null);
});

test("Auth verifier calls Supabase user endpoint and returns verified UUID only", async () => {
  let call;
  const verify = createSupabaseAuthVerifier({
    supabaseUrl: "https://project.supabase.co",
    publishableKey: "sb_publishable_test",
    fetchImpl: async (url, options) => {
      call = { url, options };
      return Response.json({ id: userId, user_metadata: { role: "admin" } });
    },
  });
  assert.equal(await verify(token), userId);
  assert.equal(call.url, "https://project.supabase.co/auth/v1/user");
  assert.equal(call.options.headers.Authorization, "Bearer " + token);
  assert.equal(call.options.headers.apikey, "sb_publishable_test");
});

test("Auth verifier rejects malformed token before network access", async () => {
  let called = false;
  const verify = createSupabaseAuthVerifier({
    supabaseUrl: "https://project.supabase.co",
    publishableKey: "sb_publishable_test",
    fetchImpl: async () => { called = true; return Response.json({ id: userId }); },
  });
  await assert.rejects(() => verify("bad"), error => error.status === 401);
  assert.equal(called, false);
});

test("Auth verifier maps invalid credentials to 401 and service failures to 503", async t => {
  for (const [status, expected] of [[401, 401], [403, 401], [429, 503], [500, 503]]) {
    await t.test(String(status), async () => {
      const verify = createSupabaseAuthVerifier({
        supabaseUrl: "https://project.supabase.co",
        publishableKey: "sb_publishable_test",
        fetchImpl: async () => new Response(null, { status }),
      });
      await assert.rejects(() => verify(token), error => error.status === expected);
    });
  }
});

test("Auth verifier rejects malformed identity payloads", async () => {
  const verify = createSupabaseAuthVerifier({
    supabaseUrl: "https://project.supabase.co",
    publishableKey: "sb_publishable_test",
    fetchImpl: async () => Response.json({ id: "not-a-uuid" }),
  });
  await assert.rejects(() => verify(token), error => error.status === 401);
});

test("Auth verifier requires HTTPS and explicit configuration", () => {
  assert.throws(() => createSupabaseAuthVerifier({ supabaseUrl: "http://project.supabase.co", publishableKey: "x" }), /HTTPS/);
  assert.throws(() => createSupabaseAuthVerifier({ supabaseUrl: "https://project.supabase.co" }), /PUBLISHABLE_KEY/);
});
