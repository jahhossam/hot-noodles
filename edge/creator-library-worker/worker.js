import pg from "pg";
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
export function createCreatorLibraryWorker({ createClient } = {}) {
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
      return json(501, { error: "Creator Library Worker route is not implemented yet." });
    },
  };
}
export default createCreatorLibraryWorker();
