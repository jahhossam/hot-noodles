import pg from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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

      const catalogueMatch = /^\/api\/creators\/([^/]+)\/library\/catalogue$/.exec(url.pathname);
      if (catalogueMatch && request.method === "GET") {
        const token = readSupabaseBearerToken(request);
        if (!token) return json(401, { error: "A valid Supabase access token is required." });
        let actorId;
        try {
          const verifier = suppliedVerifier ?? createSupabaseAuthVerifier({
            supabaseUrl: env?.SUPABASE_URL,
            publishableKey: env?.SUPABASE_PUBLISHABLE_KEY,
          });
          actorId = await verifier(token);
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 503;
          return json(status === 401 ? 401 : 503, {
            error: status === 401 ? "Supabase access token is invalid or expired." :
              "Authentication verification is temporarily unavailable.",
          });
        }
        let creatorId;
        try { creatorId = decodeURIComponent(catalogueMatch[1]); }
        catch { return json(400, { error: "Creator ID is invalid." }); }
        if (!UUID.test(creatorId) || !UUID.test(actorId || "")) {
          return json(400, { error: "Creator or viewer ID is invalid." });
        }
        const limitValue = url.searchParams.get("limit");
        const limit = limitValue === null ? 25 : Number(limitValue);
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
          return json(400, { error: "Catalogue limit must be between 1 and 50." });
        }
        let beforeCreatedAt = null;
        let beforeId = null;
        const cursor = url.searchParams.get("cursor");
        if (cursor !== null) {
          if (cursor.length > 512) return json(400, { error: "Catalogue cursor is invalid." });
          try {
            const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
            if (!decoded || typeof decoded.createdAt !== "string" ||
                !UUID.test(decoded.id || "") ||
                !Number.isFinite(new Date(decoded.createdAt).getTime())) throw new Error("Invalid cursor");
            beforeCreatedAt = new Date(decoded.createdAt).toISOString();
            beforeId = decoded.id;
          } catch {
            return json(400, { error: "Catalogue cursor is invalid." });
          }
        }
        if (!validHyperdrive(env)) {
          return json(503, { error: "Creator Library database is temporarily unavailable." });
        }
        const creatorView = creatorId === actorId;
        const client = makeClient(env.HYPERDRIVE.connectionString);
        try {
          await client.connect();
          await client.query("SET ROLE private_media_gateway");
          if (!creatorView) {
            const membershipResult = await client.query(
              "SELECT state, starts_at, ends_at FROM private_media.creator_library_memberships WHERE creator_id = $1 AND member_id = $2 LIMIT 1",
              [creatorId, actorId],
            );
            const membership = membershipResult.rows?.[0];
            const now = Date.now();
            const starts = membership?.starts_at == null ? NaN : new Date(membership.starts_at).getTime();
            const ends = membership?.ends_at == null ? null : new Date(membership.ends_at).getTime();
            const active = membership?.state === "active" && Number.isFinite(starts) &&
              starts <= now && (ends === null || (Number.isFinite(ends) && ends > now));
            if (!active) return json(403, { error: "An active Creator Library membership is required." });
          }
          const result = await client.query(
            "SELECT id, creator_id, title, description, duration_seconds, poster_media_id, lifecycle, moderation_status, downloads_enabled, created_at, published_at FROM private_media.creator_library_assets WHERE creator_id = $1 AND lifecycle <> 'removed' AND ($2::boolean OR (lifecycle = 'published' AND moderation_status = 'approved')) AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid)) ORDER BY created_at DESC, id DESC LIMIT $5",
            [creatorId, creatorView, beforeCreatedAt, beforeId, limit + 1],
          );
          const hasMore = result.rows.length > limit;
          const rows = result.rows.slice(0, limit);
          const assets = rows.map(row => ({
            id: row.id,
            creatorId: row.creator_id,
            title: row.title,
            description: row.description,
            durationSeconds: Number(row.duration_seconds),
            posterMediaId: row.poster_media_id,
            lifecycle: row.lifecycle,
            moderationStatus: row.moderation_status,
            downloadsEnabled: Boolean(row.downloads_enabled),
            createdAt: new Date(row.created_at).toISOString(),
            publishedAt: row.published_at == null ? null : new Date(row.published_at).toISOString(),
          }));
          const last = rows[rows.length - 1];
          const nextCursor = hasMore && last ? Buffer.from(JSON.stringify({
            createdAt: new Date(last.created_at).toISOString(),
            id: last.id,
          })).toString("base64url") : null;
          return json(200, { creator: creatorView, assets, hasMore, nextCursor });
        } catch {
          return json(503, { error: "Creator Library catalogue is temporarily unavailable." });
        } finally {
          try { await client.end(); } catch {}
        }
      }

      const playbackSessionMatch = /^\/api\/creators\/([^/]+)\/library\/assets\/([^/]+)\/playback-session$/.exec(url.pathname);
      if (playbackSessionMatch && ["POST", "DELETE"].includes(request.method)) {
        const token = readSupabaseBearerToken(request);
        if (!token) return json(401, { error: "A valid Supabase access token is required." });
        let viewerId;
        try {
          const verifier = suppliedVerifier ?? createSupabaseAuthVerifier({
            supabaseUrl: env?.SUPABASE_URL,
            publishableKey: env?.SUPABASE_PUBLISHABLE_KEY,
          });
          viewerId = await verifier(token);
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 503;
          return json(status === 401 ? 401 : 503, {
            error: status === 401 ? "Supabase access token is invalid or expired." :
              "Authentication verification is temporarily unavailable.",
          });
        }
        let creatorId, assetId;
        try {
          creatorId = decodeURIComponent(playbackSessionMatch[1]);
          assetId = decodeURIComponent(playbackSessionMatch[2]);
        } catch { return json(400, { error: "Creator or asset ID is invalid." }); }
        if (!UUID.test(creatorId) || !UUID.test(assetId) || !UUID.test(viewerId || "")) {
          return json(400, { error: "Creator, asset or viewer ID is invalid." });
        }
        const cookiePath = url.pathname.replace(/\/playback-session$/, "/playback");
        const clearCookie = "cl_playback=; Path=" + cookiePath + "; Max-Age=0; HttpOnly; Secure; SameSite=Lax";
        const cookieToken = (() => {
          for (const part of (request.headers.get("cookie") || "").split(";")) {
            const separator = part.indexOf("=");
            if (separator >= 0 && part.slice(0, separator).trim() === "cl_playback") {
              try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
            }
          }
          return null;
        })();
        if (!validHyperdrive(env)) return json(503, { error: "Creator Library database is temporarily unavailable." });
        const client = makeClient(env.HYPERDRIVE.connectionString);
        try {
          await client.connect();
          await client.query("BEGIN");
          await client.query("SET LOCAL ROLE private_media_gateway");
          if (request.method === "POST") {
            const now = new Date();
            const sessionId = randomUUID();
            const rawToken = randomBytes(32).toString("base64url");
            const tokenHash = createHash("sha256").update(rawToken, "utf8").digest();
            const idleExpiry = new Date(now.getTime() + 120000).toISOString();
            const absoluteExpiry = new Date(now.getTime() + 14400000).toISOString();
            const result = await client.query(
              "SELECT private_media.create_creator_library_playback_session($1,$2,$3,$4,$5,$6,$7,$8,$9) AS created",
              [sessionId, viewerId, creatorId, assetId, tokenHash, now.toISOString(), idleExpiry, absoluteExpiry, env.SUPABASE_PROJECT_REF],
            );
            if (result.rows?.[0]?.created !== true) {
              await client.query("ROLLBACK");
              return json(403, { error: "Playback access is no longer authorized." });
            }
            await client.query("COMMIT");
            return new Response(JSON.stringify({ playbackUrl: cookiePath, expiresAt: absoluteExpiry }), {
              status: 201,
              headers: {
                ...SECURITY_HEADERS,
                "Content-Type": "application/json; charset=utf-8",
                "Set-Cookie": "cl_playback=" + encodeURIComponent(rawToken) + "; Path=" + cookiePath + "; Max-Age=14400; HttpOnly; Secure; SameSite=Lax",
              },
            });
          }
          if (cookieToken && /^[A-Za-z0-9_-]{40,60}$/.test(cookieToken)) {
            const tokenHash = createHash("sha256").update(cookieToken, "utf8").digest();
            await client.query(
              "SELECT private_media.revoke_creator_library_playback_session($1,$2,$3,$4,$5)",
              [tokenHash, viewerId, creatorId, assetId, new Date().toISOString()],
            );
          }
          await client.query("COMMIT");
          return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, "Set-Cookie": clearCookie } });
        } catch {
          try { await client.query("ROLLBACK"); } catch {}
          return json(503, { error: "Creator Library playback session service is temporarily unavailable." });
        } finally {
          try { await client.end(); } catch {}
        }
      }

      return json(501, { error: "Creator Library Worker route is not implemented yet." });
    },
  };
}
export default createCreatorLibraryWorker();
