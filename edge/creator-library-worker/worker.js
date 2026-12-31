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

/**
 * Native Workers entry point foundation.
 *
 * This first slice deliberately exposes only health and database readiness.
 * Application routes remain closed until their Node HTTP adapters have been
 * ported and contract-tested against the existing gateway.
 */
export function createCreatorLibraryWorker({ createClient } = {}) {
  const makeClient = createClient ?? (connectionString =>
    new Client({ connectionString }));

  return {
    async fetch(request, env) {
      const url = new URL(request.url);

      if (request.method === "GET" && url.pathname === "/healthz") {
        return json(200, {
          status: "ok",
          service: "creator-library-cloudflare-worker",
        });
      }

      if (request.method === "GET" && url.pathname === "/readyz") {
        if (!validHyperdrive(env)) {
          return json(503, {
            status: "not_ready",
            service: "creator-library-cloudflare-worker",
            reason: "hyperdrive_binding_missing",
          });
        }

        const client = makeClient(env.HYPERDRIVE.connectionString);
        try {
          await client.connect();
          const result = await client.query(`
            SELECT
              current_user AS database_user,
              COALESCE(role.rolsuper, false) AS is_superuser,
              COALESCE(role.rolbypassrls, false) AS bypasses_rls,
              pg_has_role(current_user, 'private_media_gateway', 'MEMBER')
                AS can_assume_gateway_role
            FROM pg_roles AS role
            WHERE role.rolname = current_user
          `);
          const row = result.rows?.[0];
          const safeRole = row &&
            row.is_superuser === false &&
            row.bypasses_rls === false &&
            row.can_assume_gateway_role === true;

          if (!safeRole) {
            return json(503, {
              status: "not_ready",
              service: "creator-library-cloudflare-worker",
              reason: "database_role_not_least_privilege",
            });
          }

          return json(200, {
            status: "ready",
            service: "creator-library-cloudflare-worker",
            database: "connected",
            role: "least_privilege",
          });
        } catch {
          return json(503, {
            status: "not_ready",
            service: "creator-library-cloudflare-worker",
            reason: "database_unavailable",
          });
        } finally {
          try { await client.end(); } catch {}
        }
      }

      return json(501, {
        error: "Creator Library Worker route is not implemented yet.",
      });
    },
  };
}

export default createCreatorLibraryWorker();
