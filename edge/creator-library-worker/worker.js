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

const b64url = bytes => {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};
const utf8b64url = value => b64url(new TextEncoder().encode(value));
async function signDeliveryJwt(env, { viewerId, creatorId, assetId, uploadSessionId, objectKey }) {
  if (!env?.SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK ||
      !/^[a-z0-9][a-z0-9-]{4,62}$/.test(env?.SUPABASE_PROJECT_REF || "")) {
    throw new Error("Creator Library delivery signing configuration is missing.");
  }
  const jwk = typeof env.SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK === "string"
    ? JSON.parse(env.SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK)
    : env.SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK;
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" ||
      typeof jwk.kid !== "string" || !jwk.kid) throw new Error("Invalid Creator Library ES256 signing key.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = utf8b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid: jwk.kid }));
  const payload = utf8b64url(JSON.stringify({
    role: "private_media_creator_library_delivery_worker",
    sub: viewerId, iat: issuedAt, exp: issuedAt + 30, jti: randomUUID(),
    storage_operation: "select", storage_bucket: "creator-library-private",
    storage_object_key: objectKey, storage_project_ref: env.SUPABASE_PROJECT_REF,
    viewer_id: viewerId, creator_id: creatorId, creator_library_asset_id: assetId,
  }));
  const input = header + "." + payload;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  return input + "." + b64url(signature);
}
function readPlaybackCookie(request) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator >= 0 && part.slice(0, separator).trim() === "cl_playback") {
      try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
    }
  }
  return null;
}
async function withGatewayRole(client, operation) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL ROLE private_media_gateway");
    const result = await operation();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function createCreatorLibraryWorker({ createClient, verifyAccessToken: suppliedVerifier, fetchImpl = fetch } = {}) {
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


      const playbackMatch = /^\/api\/creators\/([^/]+)\/library\/assets\/([^/]+)\/playback$/.exec(url.pathname);
      if (playbackMatch && ["GET", "HEAD"].includes(request.method)) {
        let creatorId, assetId;
        try {
          creatorId = decodeURIComponent(playbackMatch[1]);
          assetId = decodeURIComponent(playbackMatch[2]);
        } catch { return json(400, { error: "Creator or asset ID is invalid." }); }
        if (!UUID.test(creatorId) || !UUID.test(assetId)) {
          return json(400, { error: "Creator or asset ID is invalid." });
        }
        const cookieToken = readPlaybackCookie(request);
        if (!cookieToken || !/^[A-Za-z0-9_-]{40,60}$/.test(cookieToken)) {
          return json(401, { error: "A valid playback session is required." });
        }
        const range = request.headers.get("range");
        if (range !== null && !/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/.test(range)) {
          return new Response(JSON.stringify({ error: "A single valid byte range is required." }), {
            status: 416, headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" },
          });
        }
        if (!validHyperdrive(env)) return json(503, { error: "Creator Library database is temporarily unavailable." });
        const client = makeClient(env.HYPERDRIVE.connectionString);
        let viewerId, target;
        const tokenHash = createHash("sha256").update(cookieToken, "utf8").digest();
        const audit = async (actorId, decision, reasonCode, status) => withGatewayRole(client, async () => {
          await client.query(
            "INSERT INTO private_media.creator_library_access_audit (occurred_at, creator_id, asset_id, actor_id, action, decision, reason_code, http_status, method, range_requested) VALUES ($1,$2,$3,$4,'video_playback',$5,$6,$7,$8,$9)",
            [new Date().toISOString(), creatorId, assetId, actorId, decision, reasonCode, status, request.method, range !== null],
          );
        });
        try {
          await client.connect();
          const sessionResult = await withGatewayRole(client, () => client.query(
            "SELECT viewer_id, session_id FROM private_media.authorize_creator_library_playback_session($1,$2,$3,$4,$5)",
            [tokenHash, creatorId, assetId, new Date().toISOString(), 120],
          ));
          const session = sessionResult.rows?.[0];
          if (!session) return json(403, { error: "Playback session expired or access is no longer authorized." });
          viewerId = session.viewer_id;
          const targetResult = await withGatewayRole(client, () => client.query(
            "SELECT asset_id, creator_id, upload_session_id, object_key, mime_type, size_bytes FROM private_media.get_creator_library_playback_target($1,$2,$3,$4)",
            [creatorId, assetId, viewerId, env.SUPABASE_PROJECT_REF],
          ));
          target = targetResult.rows?.[0];
          if (!target || target.object_key !== target.creator_id + "/" + target.upload_session_id + "/video.mp4" ||
              target.mime_type !== "video/mp4" || !Number.isSafeInteger(Number(target.size_bytes)) || Number(target.size_bytes) < 1) {
            await audit(viewerId, "deny", "video_unavailable_or_access_denied", 404);
            return json(404, { error: "Video is unavailable or access is not authorized." });
          }
          let deliveryToken;
          try {
            deliveryToken = await signDeliveryJwt(env, {
              viewerId, creatorId, assetId,
              uploadSessionId: target.upload_session_id,
              objectKey: target.object_key,
            });
          } catch {
            await audit(viewerId, "deny", "delivery_signing_unavailable", 503);
            return json(503, { error: "Private video delivery is not configured." });
          }
          const encodedKey = target.object_key.split("/").map(encodeURIComponent).join("/");
          const storageUrl = env.SUPABASE_URL.replace(/\/$/, "") +
            "/storage/v1/object/authenticated/creator-library-private/" + encodedKey;
          let upstream;
          try {
            upstream = await fetchImpl(storageUrl, {
              method: request.method,
              headers: {
                Authorization: "Bearer " + deliveryToken,
                apikey: env.SUPABASE_PUBLISHABLE_KEY,
                ...(range ? { Range: range } : {}),
              },
              redirect: "error",
            });
          } catch {
            await audit(viewerId, "deny", "storage_delivery_unavailable", 502);
            return json(502, { error: "Private video delivery is temporarily unavailable." });
          }
          if (![200, 206].includes(upstream.status) || (request.method !== "HEAD" && !upstream.body)) {
            const status = upstream.status === 401 || upstream.status === 403 ? 403 :
              upstream.status === 404 ? 404 : upstream.status === 416 ? 416 : 502;
            try { await upstream.body?.cancel(); } catch {}
            await audit(viewerId, "deny", status === 403 ? "storage_reauthorization_denied" :
              status === 404 ? "storage_object_unavailable" : "storage_delivery_failed", status);
            return new Response(JSON.stringify({ error: "Private video delivery failed." }), {
              status, headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" },
            });
          }
          await audit(viewerId, "allow", "video_stream_authorized", upstream.status);
          const headers = new Headers({
            ...SECURITY_HEADERS,
            "Content-Type": "video/mp4",
            "Content-Disposition": "inline",
            "Cache-Control": "private, no-store",
            "Accept-Ranges": "bytes",
          });
          for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
            const value = upstream.headers.get(name);
            if (value) headers.set(name, value);
          }
          return new Response(request.method === "HEAD" ? null : upstream.body, {
            status: upstream.status, headers,
          });
        } catch {
          return json(503, { error: "Creator Library playback authorization is temporarily unavailable." });
        } finally {
          try { await client.end(); } catch {}
        }
      }


      const createUploadMatch = /^\/api\/creators\/([^/]+)\/library\/uploads$/.exec(url.pathname);
      const uploadStatusMatch = /^\/api\/creator-library\/uploads\/([^/]+)$/.exec(url.pathname);
      if ((createUploadMatch && request.method === "POST") ||
          (uploadStatusMatch && ["GET", "DELETE"].includes(request.method))) {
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
        if (!UUID.test(actorId || "")) return json(401, { error: "Authenticated user identity is invalid." });
        if (!validHyperdrive(env)) return json(503, { error: "Creator Library database is temporarily unavailable." });

        let uploadId = null;
        let uploadPayload = null;
        let creatorId = actorId;
        if (createUploadMatch) {
          try { creatorId = decodeURIComponent(createUploadMatch[1]); }
          catch { return json(400, { error: "Creator ID is invalid." }); }
          if (!UUID.test(creatorId)) return json(400, { error: "Creator ID is invalid." });
          if (creatorId !== actorId) return json(403, { error: "Only the creator can upload to their own library." });
          if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
            return json(415, { error: "Content-Type must be application/json." });
          }
          const declaredLength = Number(request.headers.get("content-length") || 0);
          if (declaredLength > 8192) return json(413, { error: "Request body is too large." });
          let body;
          try {
            const raw = await request.text();
            if (new TextEncoder().encode(raw).byteLength > 8192) return json(413, { error: "Request body is too large." });
            body = JSON.parse(raw);
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid body");
          } catch { return json(400, { error: "A valid JSON object is required." }); }
          const allowedTypes = new Set(["video/mp4", "video/quicktime", "video/webm"]);
          const sha256Pattern = /^[a-f0-9]{64}$/i;
          if (Object.keys(body).some(key => !["contentType", "sizeBytes", "sha256"].includes(key)) ||
              !allowedTypes.has(body.contentType) ||
              !Number.isSafeInteger(body.sizeBytes) || body.sizeBytes < 1 || body.sizeBytes > 300 * 1024 * 1024 ||
              (body.sha256 !== undefined && (typeof body.sha256 !== "string" || !sha256Pattern.test(body.sha256)))) {
            return json(400, { error: "Upload metadata is invalid. Supply an allowed video type, positive byte size and optional SHA-256." });
          }
          if (typeof env.SUPABASE_URL !== "string" || !/^https:\/\//.test(env.SUPABASE_URL)) {
            return json(503, { error: "Creator Library Storage is not configured." });
          }
          uploadPayload = body;
          uploadId = randomUUID();
        } else {
          try { uploadId = decodeURIComponent(uploadStatusMatch[1]); }
          catch { return json(400, { error: "Upload ID is invalid." }); }
          if (!UUID.test(uploadId)) return json(400, { error: "Upload ID is invalid." });
        }

        const client = makeClient(env.HYPERDRIVE.connectionString);
        try {
          await client.connect();
          await client.query("BEGIN");
          await client.query("SET LOCAL ROLE private_media_gateway");
          if (createUploadMatch) {
            const body = uploadPayload;
            const createdAt = new Date();
            const expiresAt = new Date(createdAt.getTime() + 30 * 60 * 1000);
            const objectKey = creatorId + "/" + uploadId + "/source";
            const inserted = await client.query(
              `INSERT INTO private_media.creator_library_upload_sessions
                (id, creator_id, created_by, staging_object_key, expected_content_type,
                 expected_size_bytes, expected_sha256, expires_at, created_at, updated_at)
               VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$8)
               RETURNING id, state, expected_content_type, expected_size_bytes,
                         expires_at, created_at, updated_at, uploaded_at, processed_at, failure_code`,
              [uploadId, creatorId, objectKey, body.contentType, body.sizeBytes,
                body.sha256?.toLowerCase() ?? null, expiresAt.toISOString(), createdAt.toISOString()],
            );
            await client.query("COMMIT");
            const row = inserted.rows[0];
            const endpoint = new URL("/storage/v1/upload/resumable", env.SUPABASE_URL).toString();
            return json(201, {
              upload: {
                uploadId: row.id, state: row.state, expectedContentType: row.expected_content_type,
                expectedSizeBytes: Number(row.expected_size_bytes), expiresAt: new Date(row.expires_at).toISOString(),
                createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
                uploadedAt: null, processedAt: null, failureCode: null,
              },
              tus: {
                endpoint, authMode: "supabase-user",
                metadata: {
                  bucketName: "creator-library-staging", objectName: objectKey,
                  contentType: body.contentType, cacheControl: "3600",
                },
                headers: { "Tus-Resumable": "1.0.0", "x-upsert": "false" },
                maxUploadBytes: 300 * 1024 * 1024, expiresAt: expiresAt.toISOString(),
              },
            });
          }
          if (request.method === "DELETE") {
            const changed = await client.query(
              "UPDATE private_media.creator_library_upload_sessions SET state = CASE WHEN expires_at <= now() THEN 'expired' ELSE 'cancelled' END, updated_at = now() WHERE id = $1 AND creator_id = $2 AND state IN ('created', 'uploading', 'uploaded') RETURNING id, creator_id, staging_bucket, staging_object_key, state",
              [uploadId, actorId],
            );
            let session = changed.rows[0];
            if (!session) {
              const existing = await client.query("SELECT id, creator_id, staging_bucket, staging_object_key, state FROM private_media.creator_library_upload_sessions WHERE id = $1 AND creator_id = $2", [uploadId, actorId]);
              session = existing.rows[0];
            }
            if (!session) { await client.query("ROLLBACK"); return json(404, { error: "Upload session not found." }); }
            if (!["cancelled", "expired"].includes(session.state)) { await client.query("ROLLBACK"); return json(409, { error: "Only an unprocessed upload can be cancelled." }); }
            await client.query("INSERT INTO private_media.creator_library_upload_cleanup_jobs (upload_session_id, creator_id, staging_bucket, staging_object_key, state, attempts, available_at) VALUES ($1,$2,$3,$4,'queued',0,now()) ON CONFLICT (upload_session_id) DO NOTHING", [session.id, session.creator_id, session.staging_bucket, session.staging_object_key]);
            const cleanup = await client.query("SELECT id, state FROM private_media.creator_library_upload_cleanup_jobs WHERE upload_session_id = $1", [session.id]);
            await client.query("COMMIT");
            const job = cleanup.rows[0];
            return json(job?.state === "completed" ? 200 : 202, { upload: { uploadId, state: session.state }, cleanup: job ? { jobId: job.id, state: job.state } : null });
          }
          const result = await client.query(
            `SELECT id, state, expected_content_type, expected_size_bytes, expires_at,
                    created_at, updated_at, uploaded_at, processed_at, failure_code
             FROM private_media.creator_library_upload_sessions
             WHERE id = $1 AND creator_id = $2 AND expires_at > now()`,
            [uploadId, actorId],
          );
          await client.query("COMMIT");
          const row = result.rows[0];
          if (!row) return json(404, { error: "Upload session not found." });
          return json(200, { upload: {
            uploadId: row.id, state: row.state, expectedContentType: row.expected_content_type,
            expectedSizeBytes: Number(row.expected_size_bytes), expiresAt: new Date(row.expires_at).toISOString(),
            createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
            uploadedAt: row.uploaded_at ? new Date(row.uploaded_at).toISOString() : null,
            processedAt: row.processed_at ? new Date(row.processed_at).toISOString() : null,
            failureCode: row.failure_code,
          }});
        } catch {
          try { await client.query("ROLLBACK"); } catch {}
          return json(503, { error: "Creator Library upload service is temporarily unavailable." });
        } finally {
          try { await client.end(); } catch {}
        }
      }

      return json(501, { error: "Creator Library Worker route is not implemented yet." });
    },
  };
}
export default createCreatorLibraryWorker();
