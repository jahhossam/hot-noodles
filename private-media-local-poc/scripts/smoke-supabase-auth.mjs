import assert from "node:assert/strict";
import { createSupabaseAuthVerifier } from "../src/supabase-auth.js";

const supabaseUrl = process.env.SUPABASE_AUTH_URL;
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!supabaseUrl || !publishableKey) {
  throw new Error("SUPABASE_AUTH_URL and SUPABASE_PUBLISHABLE_KEY are required.");
}

const verify = createSupabaseAuthVerifier({
  supabaseUrl,
  publishableKey,
  timeoutMs: 8000,
});

// An intentionally invalid, well-formed bearer token must be rejected by the
// real hosted Auth service. A 401 from the verifier proves the request reached
// Supabase Auth; network/5xx failures remain 503 and fail this test.
await assert.rejects(
  () => verify("invalid.integration.test.token.value"),
  error => error.status === 401 && /invalid or expired/.test(error.message),
);

const malformed = createSupabaseAuthVerifier({
  supabaseUrl,
  publishableKey,
  fetchImpl: async () => { throw new Error("Must not make a request for malformed tokens."); },
});
await assert.rejects(
  () => malformed("short"),
  error => error.status === 401,
);

// An unavailable Auth service must fail closed, never authenticate a caller.
const unavailable = createSupabaseAuthVerifier({
  supabaseUrl,
  publishableKey,
  fetchImpl: async () => { throw new Error("simulated network outage"); },
});
await assert.rejects(
  () => unavailable("this.is.a.long.enough.test.token"),
  error => error.status === 503,
);

process.stdout.write("PASS: live Supabase Auth endpoint rejected an invalid token; malformed tokens and Auth outages fail closed.\\n");
