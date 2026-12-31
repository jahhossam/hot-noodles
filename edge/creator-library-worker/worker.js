import pg from "pg";
import { createSupabaseAuthVerifier, readSupabaseBearerToken } from "./supabase-auth.js";
const { Client } = pg;
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};
function json(status, body) {
  return Response.json(body, { status, headers: SECURITY_HEADERS });
}
function validHyperdrive(env) {
  return typeof env?.HYPERDRIVE?.connectionString === "string" &&
    env.HYPERDRIVE.connectionString.startsWith("postgres");
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function createCreatorLibraryWorker({ createClient, verifyAccessToken: suppliedVerifier } = {}) {
  const makeClient = createClient ?? (connectionString => new Client({ connectionString }));
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/healthz") {
        return json(200, { status: "ok", service: "creator-library-cloudflare-worker" });
      }
      if (request.method === "GET" && url.pathname === "/readyz") {
        if (!validHyperdrive(env)) return json(503, {
          status: "not_ready", service: "creator-library-cloudflare-worker",
          reason: "hyperdrive_binding_missing",
        });
        const client = makeClient(env.HYPERDRIVE.connectionString);
        try {
          await client.connect();
          // LOGIN identity is NOINHERIT: explicitly assume the scoped group role.
          await client.query("SET ROLE private_media_gateway");
          const result = await client.query(`
            SELECT session_user AS login_role, current_user AS active_role,
              COALESCE(login.rolcanlogin, false) AS can_login,
              COALESCE(login.rolsuper, false) AS is_superuser,
              COALESCE(login.rolbypassrls, false) AS bypasses_rls
            FROM pg_roles AS login WHERE login.rolname = session_user
          `);
          const row = result.rows?.[0];
          const safeRole = row &&
            !["postgres", "service_role", "private_media_gateway"].includes(row.login_role) &&
            row.can_login === true && row.is_superuser === false &&
            row.bypasses_rls === false && row.active_role === "private_media_gateway";
          if (!safeRole) return json(503, {
            status: "not_ready", service: "creator-library-cloudflare-worker",
            reason: "database_role_not_least_privilege",
          });
          return json(200, {
            status: "ready", service: "creator-library-cloudflare-worker",
            database: "connected", role: "least_privilege",
          });
        } catch {
          return json(503, {
            status: "not_ready", service: "creator-library-cloudflare-worker",
            reason: "database_unavailable_or_role_switch_failed",
          });
        } finally {
          try { await client.end(); } catch {}
        }
      }
      const membershipMatch = /^\/api\/creators\/([^/]+)\/membership$/.exec(url.pathname);
      if (membershipMatch && request.method === "GET") {
        const token = readSupabaseBearerToken(request);
        if (!token) return json(401, { error: "A valid Supabase access token is required." });
        let actorId;
        try {
          const verifier = suppliedVerifier ?? createSupabaseAuthVerifier({ supabaseUrl: env?.SUPABASE_URL, publishableKey: env?.SUPABASE_PUBLISHABLE_KEY });
          actorId = await verifier(token);
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 503;
          return json(status === 401 ? 401 : 503, { error: status === 401 ? "Supabase access token is invalid or expired." : "Authentication verification is temporarily unavailable." });
        }
        let creatorId;
        try { creatorId = decodeURIComponent(membershipMatch[1]); }
        catch { return json(400, { error: "Creator ID is invalid." }); }
        if (!UUID.test(creatorId) || !UUID.test(actorId || "")) return json(400, { error: "Creator or member ID is invalid." });
        if (creatorId === actorId) return json(200, { creator: true, membership: null, active: true });
        if (!validHyperdrive(env)) return json(503, { error: "Creator Library database is temporarily unavailable." });
        const client = makeClient(env.HYPERDRIVE.connectionString);
        try {
          await client.connect();
          await client.query("SET ROLE private_media_gateway");
          const result = await client.query("SELECT id, state, starts_at, ends_at FROM private_media.creator_library_memberships WHERE creator_id = $1 AND member_id = $2 LIMIT 1", [creatorId, actorId]);
          const row = result.rows?.[0];
          if (!row) return json(200, { creator: false, membership: null, active: false });
          const startsAt = row.starts_at == null ? null : new Date(row.starts_at).toISOString();
          const endsAt = row.ends_at == null ? null : new Date(row.ends_at).toISOString();
          const now = Date.now();
          const active = row.state === "active" && startsAt !== null && new Date(startsAt).getTime() <= now && (endsAt === null || new Date(endsAt).getTime() > now);
          return json(200, { creator: false, active, membership: { id: row.id, state: row.state === "active" && !active ? "expired" : row.state, startsAt, endsAt } });
        } catch {
          return json(503, { error: "Creator Library membership lookup is temporarily unavailable." });
        } finally {
          try { await client.end(); } catch {}
        }
      }
      return json(501, { error: "Creator Library Worker route is not implemented yet." });
    },
  };
}
export default createCreatorLibraryWorker();
