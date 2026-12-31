import { createServer } from "node:http";
import { Readable } from "node:stream";
import { Pool } from "pg";
import { createSupabaseAuthVerifier } from "./supabase-auth.js";
import { PostgresCreatorLibraryVideoRepository } from "./postgres-creator-library-video-repository.js";
import { createCreatorLibraryTusUploadProvider } from "./creator-library-tus-upload-provider.js";
import { createCreatorLibraryStorageVerifier } from "./creator-library-storage-verifier.js";
import { createCreatorLibraryUploadHandler } from "./creator-library-upload-http.js";
import { readSupabaseBearerToken } from "./supabase-auth.js";
import { PostgresCreatorLibraryAccessRepository } from "./postgres-creator-library-access-repository.js";
import { PostgresCreatorLibraryMembershipRepository } from "./postgres-creator-library-membership-repository.js";
import { PostgresCreatorLibraryCatalogueRepository } from "./postgres-creator-library-catalogue-repository.js";
import { PostgresCreatorLibraryPlaybackRepository } from "./postgres-creator-library-playback-repository.js";
import { createCreatorLibraryDeliveryTokenIssuer } from "./creator-library-delivery-token-issuer.js";
import { PostgresCreatorLibraryPlaybackSessionRepository } from "./postgres-creator-library-playback-session-repository.js";

const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
const DEFAULT_PORT = 4180;

function configError(message) {
  throw new Error("Creator Library gateway configuration error: " + message);
}

function parseConfig(env) {
  const required = [
    "CREATOR_LIBRARY_DATABASE_URL",
    "CREATOR_LIBRARY_PUBLIC_ORIGIN",
    "SUPABASE_URL",
    "SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SUBJECT",
    "SUPABASE_PROJECT_REF",
  ];
  for (const key of required) {
    if (typeof env[key] !== "string" || !env[key].trim()) configError(key + " is required.");
  }
  if (!env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SIGNING_JWK && !env.SUPABASE_LEGACY_JWT_SECRET) {
    configError("Configure an ES256 worker signing JWK or an explicit legacy HS256 JWT secret.");
  }
  if (env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SIGNING_JWK && env.SUPABASE_LEGACY_JWT_SECRET) {
    configError("Configure only one worker JWT signing key.");
  }

  let databaseUrl;
  try { databaseUrl = new URL(env.CREATOR_LIBRARY_DATABASE_URL); }
  catch { configError("CREATOR_LIBRARY_DATABASE_URL must be a valid PostgreSQL URL."); }
  if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol)) {
    configError("CREATOR_LIBRARY_DATABASE_URL must use PostgreSQL.");
  }
  const databaseUser = decodeURIComponent(databaseUrl.username || "").toLowerCase();
  if (!databaseUser || !databaseUrl.password || ["postgres", "service_role", "supabase_admin", "authenticator", "private_media_gateway", "private_media_creator_library_worker", "private_media_creator_library_storage_worker"].includes(databaseUser)) {
    configError("Use a dedicated backend login role that is a member of private_media_gateway; never connect as postgres or service_role.");
  }
  const loopbackDatabase = ["localhost", "127.0.0.1", "::1"].includes(databaseUrl.hostname);
  if (!loopbackDatabase && !["require", "verify-ca", "verify-full"].includes(databaseUrl.searchParams.get("sslmode"))) {
    configError("Remote PostgreSQL connections must require TLS.");
  }

  let supabaseUrl;
  try { supabaseUrl = new URL(env.SUPABASE_URL); }
  catch { configError("SUPABASE_URL must be a valid URL."); }
  const loopbackSupabase = supabaseUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(supabaseUrl.hostname);
  if (supabaseUrl.protocol !== "https:" && !loopbackSupabase) configError("Remote Supabase URLs must use HTTPS.");

  let publicOrigin;
  try { publicOrigin = new URL(env.CREATOR_LIBRARY_PUBLIC_ORIGIN); }
  catch { configError("CREATOR_LIBRARY_PUBLIC_ORIGIN must be an absolute origin."); }
  const loopbackOrigin = publicOrigin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(publicOrigin.hostname);
  if ((publicOrigin.protocol !== "https:" && !loopbackOrigin) ||
      publicOrigin.origin !== env.CREATOR_LIBRARY_PUBLIC_ORIGIN.replace(/\/$/, "") ||
      publicOrigin.pathname !== "/" || publicOrigin.search || publicOrigin.hash) {
    configError("CREATOR_LIBRARY_PUBLIC_ORIGIN must be an HTTPS origin (HTTP only for loopback tests), without a path.");
  }

  const port = env.CREATOR_LIBRARY_PORT === undefined ? DEFAULT_PORT : Number(env.CREATOR_LIBRARY_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) configError("CREATOR_LIBRARY_PORT must be between 0 and 65535.");
  const host = env.CREATOR_LIBRARY_HOST || "127.0.0.1";
  const poolMax = env.CREATOR_LIBRARY_DATABASE_POOL_MAX === undefined ? 10 : Number(env.CREATOR_LIBRARY_DATABASE_POOL_MAX);
  if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 50) configError("CREATOR_LIBRARY_DATABASE_POOL_MAX must be between 1 and 50.");

  return {
    databaseUrl: env.CREATOR_LIBRARY_DATABASE_URL,
    publicOrigin: publicOrigin.origin,
    supabaseUrl: supabaseUrl.origin,
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
    workerSubject: env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SUBJECT,
    projectRef: env.SUPABASE_PROJECT_REF,
    deliverySigningJwk: env.SUPABASE_CREATOR_LIBRARY_DELIVERY_SIGNING_JWK || env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SIGNING_JWK || null,
    signingJwk: env.SUPABASE_CREATOR_LIBRARY_STORAGE_WORKER_SIGNING_JWK || null,
    legacyJwtSecret: env.SUPABASE_LEGACY_JWT_SECRET || null,
    port, host, poolMax,
  };
}

async function readJsonBody(request, maxBytes = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid JSON object.");
    return value;
  } catch {
    throw Object.assign(new Error("A valid JSON object is required."), { status: 400 });
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  });
  response.end(JSON.stringify(body));
}

/**
 * Independent production HTTP service for Creator Library uploads.
 * It never imports or mounts the local View Once mock server.
 */
export function createCreatorLibraryProductionServer({
  env = process.env,
  fetchImpl = fetch,
  pool: suppliedPool = null,
} = {}) {
  const config = parseConfig(env);
  const ownsPool = !suppliedPool;
  const pool = suppliedPool ?? new Pool({
    connectionString: config.databaseUrl,
    max: config.poolMax,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 15000,
    application_name: "creator-library-production-gateway",
  });

  const verifyAccessToken = createSupabaseAuthVerifier({
    supabaseUrl: config.supabaseUrl,
    publishableKey: config.publishableKey,
    fetchImpl,
    timeoutMs: 5000,
  });
  const accessRepository = new PostgresCreatorLibraryAccessRepository({ pool, databaseRole: "private_media_gateway" });
  const membershipRepository = new PostgresCreatorLibraryMembershipRepository({ pool, databaseRole: "private_media_gateway" });
  const catalogueRepository = new PostgresCreatorLibraryCatalogueRepository({ pool, databaseRole: "private_media_gateway" });
  const playbackRepository = new PostgresCreatorLibraryPlaybackRepository({ pool, databaseRole: "private_media_gateway" });
  const playbackSessionRepository = new PostgresCreatorLibraryPlaybackSessionRepository({ pool, databaseRole: "private_media_gateway" });
  const issueDeliveryToken = createCreatorLibraryDeliveryTokenIssuer({
    signingJwk: config.deliverySigningJwk,
    legacyJwtSecret: config.deliverySigningJwk ? null : config.legacyJwtSecret,
    storageProjectRef: config.projectRef,
  });
  const repository = new PostgresCreatorLibraryVideoRepository({
    pool,
    gatewayRole: "private_media_gateway",
    workerRole: "private_media_creator_library_worker",
    maxUploadBytes: MAX_UPLOAD_BYTES,
  });
  const tusUploads = createCreatorLibraryTusUploadProvider({
    supabaseUrl: config.supabaseUrl,
    bucketId: "creator-library-staging",
    maxUploadBytes: MAX_UPLOAD_BYTES,
  });
  const storageVerifier = createCreatorLibraryStorageVerifier({
    projectUrl: config.supabaseUrl,
    bucketId: "creator-library-staging",
    publishableKey: config.publishableKey,
    tokenIssuerOptions: {
      signingJwk: config.signingJwk,
      legacyJwtSecret: config.legacyJwtSecret,
      subject: config.workerSubject,
    },
    fetchImpl,
  });
  const handleUpload = createCreatorLibraryUploadHandler({
    verifyAccessToken,
    repository,
    tusUploads,
    storageVerifier,
  });

  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin) {
      if (origin !== config.publicOrigin) {
        sendJson(response, 403, { error: "Origin is not allowed." });
        return;
      }
      response.setHeader("Access-Control-Allow-Origin", config.publicOrigin);
      response.setHeader("Vary", "Origin");
    }

    if (request.method === "OPTIONS") {
      if (!origin) {
        sendJson(response, 400, { error: "A valid Origin header is required for preflight." });
        return;
      }
      response.writeHead(204, {
        "Access-Control-Allow-Origin": config.publicOrigin,
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
        "Vary": "Origin",
        "Cache-Control": "no-store",
      });
      response.end();
      return;
    }

    if (request.method === "GET" && request.url === "/healthz") {
      sendJson(response, 200, { status: "ok", service: "creator-library-gateway" });
      return;
    }
    if (request.method === "GET" && request.url === "/readyz") {
      try {
        await verifyDatabaseRole();
        sendJson(response, 200, { status: "ready", service: "creator-library-gateway" });
      } catch {
        sendJson(response, 503, { status: "not_ready", service: "creator-library-gateway" });
      }
      return;
    }

    try {
      const membershipChangeMatch = /^\/api\/creators\/([^/]+)\/members\/([^/]+)\/membership$/.exec(new URL(request.url, "http://creator-library.invalid").pathname);
      if (membershipChangeMatch && request.method === "PATCH") {
        const token = readSupabaseBearerToken(request);
        if (!token) {
          sendJson(response, 401, { error: "A valid Supabase access token is required." });
          return;
        }
        let actorId;
        try { actorId = await verifyAccessToken(token); }
        catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 401;
          sendJson(response, status, { error: status === 503
            ? "Authentication verification is temporarily unavailable."
            : "Supabase access token is invalid or expired." });
          return;
        }
        let creatorId, memberId;
        try {
          creatorId = decodeURIComponent(membershipChangeMatch[1]);
          memberId = decodeURIComponent(membershipChangeMatch[2]);
        } catch {
          sendJson(response, 400, { error: "Creator or member ID is invalid." });
          return;
        }
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        if (!uuid.test(creatorId) || !uuid.test(memberId)) {
          sendJson(response, 400, { error: "Creator or member ID is invalid." });
          return;
        }
        if (actorId !== creatorId) {
          sendJson(response, 403, { error: "Only the creator can change membership access." });
          return;
        }
        const body = await readJsonBody(request);
        if (!["suspend", "reinstate"].includes(body.action) ||
            (body.reason !== undefined && typeof body.reason !== "string")) {
          sendJson(response, 400, { error: "A valid membership action and optional reason are required." });
          return;
        }
        const membership = await membershipRepository.setMembershipState({
          creatorId, memberId, actorId,
          state: body.action === "suspend" ? "suspended" : "active",
          reason: body.action === "suspend" ? (body.reason ?? "Suspended by creator") : null,
          now: new Date().toISOString(),
        });
        if (!membership) {
          sendJson(response, 404, { error: "Membership not found or no valid state transition is available." });
          return;
        }
        sendJson(response, 200, {
          membership: {
            id: membership.id,
            state: membership.state,
            startsAt: membership.startsAt,
            endsAt: membership.endsAt,
            suspendedAt: membership.suspendedAt,
          },
          active: membership.active,
        });
        return;
      }

      const membershipMatch = /^\/api\/creators\/([^/]+)\/membership$/.exec(new URL(request.url, "http://creator-library.invalid").pathname);
      if (membershipMatch && request.method === "GET") {
        const token = readSupabaseBearerToken(request);
        if (!token) {
          sendJson(response, 401, { error: "A valid Supabase access token is required." });
          return;
        }
        let actorId;
        try { actorId = await verifyAccessToken(token); }
        catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 401;
          sendJson(response, status, { error: status === 503
            ? "Authentication verification is temporarily unavailable."
            : "Supabase access token is invalid or expired." });
          return;
        }
        let creatorId;
        try { creatorId = decodeURIComponent(membershipMatch[1]); } catch {
          sendJson(response, 400, { error: "Creator ID is invalid." });
          return;
        }
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        if (!uuid.test(creatorId) || !uuid.test(actorId || "")) {
          sendJson(response, 400, { error: "Creator or member ID is invalid." });
          return;
        }
        if (creatorId === actorId) {
          sendJson(response, 200, { creator: true, membership: null, active: true });
          return;
        }
        const membership = await membershipRepository.getMembership({
          creatorId, memberId: actorId, now: new Date().toISOString(),
        });
        sendJson(response, 200, {
          creator: false,
          active: membership?.active === true,
          membership: membership ? {
            id: membership.id,
            state: membership.state,
            startsAt: membership.startsAt,
            endsAt: membership.endsAt,
          } : null,
        });
        return;
      }

      const playbackMatch = /^\/api\/creators\/([^/]+)\/library\/assets\/([^/]+)\/playback$/.exec(new URL(request.url, "http://creator-library.invalid").pathname);
      const playbackSessionMatch = /^\/api\/creators\/([^/]+)\/library\/assets\/([^/]+)\/playback-session$/.exec(new URL(request.url, "http://creator-library.invalid").pathname);
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const readPlaybackCookie = () => {
        for (const part of (request.headers.cookie || "").split(";")) {
          const separator = part.indexOf("=");
          if (separator >= 0 && part.slice(0, separator).trim() === "cl_playback") {
            try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
          }
        }
        return null;
      };
      if (playbackSessionMatch && request.method === "POST") {
        const token = readSupabaseBearerToken(request);
        if (!token) { sendJson(response, 401, { error: "A valid Supabase access token is required." }); return; }
        let viewerId;
        try { viewerId = await verifyAccessToken(token); }
        catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 401;
          sendJson(response, status, { error: status === 503 ? "Authentication verification is temporarily unavailable." : "Supabase access token is invalid or expired." });
          return;
        }
        let creatorId, assetId;
        try { creatorId = decodeURIComponent(playbackSessionMatch[1]); assetId = decodeURIComponent(playbackSessionMatch[2]); }
        catch { sendJson(response, 400, { error: "Creator or asset ID is invalid." }); return; }
        if (!uuid.test(creatorId) || !uuid.test(assetId) || !uuid.test(viewerId || "")) {
          sendJson(response, 400, { error: "Creator, asset or viewer ID is invalid." }); return;
        }
        const target = await playbackRepository.getPlaybackTarget({ creatorId, assetId, viewerId, projectRef: config.projectRef });
        if (!target) { sendJson(response, 404, { error: "Video is unavailable or access is not authorized." }); return; }
        const session = await playbackSessionRepository.create({ viewerId, creatorId, assetId, projectRef: config.projectRef });
        if (!session) { sendJson(response, 403, { error: "Playback access is no longer authorized." }); return; }
        const requestPath = new URL(request.url, "http://creator-library.invalid").pathname;
        const suffix = "/playback-session";
        const cookiePath = requestPath.endsWith(suffix) ? requestPath.slice(0, -suffix.length) + "/playback" : requestPath;
        response.writeHead(201, {
          "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
          "Set-Cookie": "cl_playback=" + encodeURIComponent(session.token) + "; Path=" + cookiePath + "; Max-Age=14400; HttpOnly; Secure; SameSite=Lax",
        });
        response.end(JSON.stringify({ playbackUrl: cookiePath, expiresAt: session.absoluteExpiresAt }));
        return;
      }
      if (playbackSessionMatch && request.method === "DELETE") {
        const token = readSupabaseBearerToken(request);
        if (!token) { sendJson(response, 401, { error: "A valid Supabase access token is required." }); return; }
        let viewerId;
        try { viewerId = await verifyAccessToken(token); }
        catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 401;
          sendJson(response, status, { error: status === 503 ? "Authentication verification is temporarily unavailable." : "Supabase access token is invalid or expired." });
          return;
        }
        let creatorId, assetId;
        try { creatorId = decodeURIComponent(playbackSessionMatch[1]); assetId = decodeURIComponent(playbackSessionMatch[2]); }
        catch { sendJson(response, 400, { error: "Creator or asset ID is invalid." }); return; }
        const cookieToken = readPlaybackCookie();
        if (cookieToken) await playbackSessionRepository.revoke({ token: cookieToken, viewerId, creatorId, assetId });
        const requestPath = new URL(request.url, "http://creator-library.invalid").pathname;
        const suffix = "/playback-session";
        const cookiePath = requestPath.endsWith(suffix) ? requestPath.slice(0, -suffix.length) + "/playback" : requestPath;
        response.writeHead(204, { "Cache-Control": "no-store", "Set-Cookie": "cl_playback=; Path=" + cookiePath + "; Max-Age=0; HttpOnly; Secure; SameSite=Lax" });
        response.end();
        return;
      }
      if (playbackMatch && ["GET", "HEAD"].includes(request.method)) {
        let creatorId, assetId;
        try { creatorId = decodeURIComponent(playbackMatch[1]); assetId = decodeURIComponent(playbackMatch[2]); }
        catch { sendJson(response, 400, { error: "Creator or asset ID is invalid." }); return; }
        if (!uuid.test(creatorId) || !uuid.test(assetId)) { sendJson(response, 400, { error: "Creator or asset ID is invalid." }); return; }
        const cookieToken = readPlaybackCookie();
        if (!cookieToken) { sendJson(response, 401, { error: "A valid playback session is required." }); return; }
        const session = await playbackSessionRepository.authorize({ token: cookieToken, creatorId, assetId });
        if (!session) { sendJson(response, 403, { error: "Playback session expired or access is no longer authorized." }); return; }
        const viewerId = session.viewerId;
        const auditPlayback = async ({ decision, reasonCode, httpStatus }) => accessRepository.appendAccessAudit({
          occurredAt: new Date().toISOString(), creatorId, assetId, actorId: viewerId,
          action: "video_playback", decision, reasonCode, httpStatus, method: request.method,
          rangeRequested: Boolean(request.headers.range),
        });
        const range = request.headers.range;
        if (range !== undefined && (typeof range !== "string" || !/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/.test(range))) {
          sendJson(response, 416, { error: "A single valid byte range is required." }); return;
        }
        const target = await playbackRepository.getPlaybackTarget({ creatorId, assetId, viewerId, projectRef: config.projectRef });
        if (!target) {
          try { await auditPlayback({ decision: "deny", reasonCode: "video_unavailable_or_access_denied", httpStatus: 404 }); }
          catch { sendJson(response, 503, { error: "Playback authorization audit is temporarily unavailable." }); return; }
          sendJson(response, 404, { error: "Video is unavailable or access is not authorized." }); return;
        }
        const deliveryToken = await issueDeliveryToken({
          viewerId, creatorId, assetId, uploadSessionId: target.uploadSessionId,
          objectKey: target.objectKey, expiresInSeconds: 30,
        });
        const encodedKey = target.objectKey.split("/").map(encodeURIComponent).join("/");
        const storageUrl = config.supabaseUrl + "/storage/v1/object/authenticated/creator-library-private/" + encodedKey;
        let upstream;
        try {
          upstream = await fetchImpl(storageUrl, {
            method: request.method,
            headers: { Authorization: "Bearer " + deliveryToken, apikey: config.publishableKey, ...(range ? { Range: range } : {}) },
            redirect: "error",
          });
        } catch { sendJson(response, 502, { error: "Private video delivery is temporarily unavailable." }); return; }
        if (![200, 206].includes(upstream.status) || (request.method !== "HEAD" && !upstream.body)) {
          const status = upstream.status === 401 || upstream.status === 403 ? 403 : upstream.status === 404 ? 404 : 502;
          try { await upstream.body?.cancel(); } catch {}
          if (status === 403 || status === 404) {
            try { await auditPlayback({ decision: "deny", reasonCode: status === 403 ? "storage_reauthorization_denied" : "storage_object_unavailable", httpStatus: status }); }
            catch { sendJson(response, 503, { error: "Playback authorization audit is temporarily unavailable." }); return; }
          }
          sendJson(response, status, { error: status === 403 ? "Video access is no longer authorized." : status === 404 ? "Video is unavailable." : "Private video delivery failed." });
          return;
        }
        try { await auditPlayback({ decision: "allow", reasonCode: "video_stream_authorized", httpStatus: upstream.status }); }
        catch { try { await upstream.body?.cancel(); } catch {} sendJson(response, 503, { error: "Playback authorization audit is temporarily unavailable." }); return; }
        const headers = {
          "Content-Type": "video/mp4", "Content-Disposition": "inline", "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Accept-Ranges": "bytes",
        };
        for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
          const value = upstream.headers.get(name); if (value) headers[name] = value;
        }
        response.writeHead(upstream.status, headers);
        if (request.method === "HEAD") { response.end(); try { await upstream.body?.cancel(); } catch {} return; }
        try {
          await new Promise((resolve, reject) => {
            const stream = Readable.fromWeb(upstream.body);
            stream.once("error", reject); response.once("error", reject); response.once("finish", resolve); stream.pipe(response);
          });
        } catch { if (!response.destroyed) response.destroy(); }
        return;
      }

      const catalogueMatch = /^\/api\/creators\/([^/]+)\/library\/catalogue$/.exec(new URL(request.url, "http://creator-library.invalid").pathname);
      if (catalogueMatch && request.method === "GET") {
        const token = readSupabaseBearerToken(request);
        if (!token) {
          sendJson(response, 401, { error: "A valid Supabase access token is required." });
          return;
        }
        let actorId;
        try { actorId = await verifyAccessToken(token); }
        catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 401;
          sendJson(response, status, { error: status === 503
            ? "Authentication verification is temporarily unavailable."
            : "Supabase access token is invalid or expired." });
          return;
        }
        let creatorId;
        try { creatorId = decodeURIComponent(catalogueMatch[1]); }
        catch {
          sendJson(response, 400, { error: "Creator ID is invalid." });
          return;
        }
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        if (!uuid.test(creatorId) || !uuid.test(actorId || "")) {
          sendJson(response, 400, { error: "Creator or viewer ID is invalid." });
          return;
        }
        const url = new URL(request.url, "http://creator-library.invalid");
        const limitValue = url.searchParams.get("limit");
        const limit = limitValue === null ? 25 : Number(limitValue);
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
          sendJson(response, 400, { error: "Catalogue limit must be between 1 and 50." });
          return;
        }
        let beforeCreatedAt = null, beforeId = null;
        const cursor = url.searchParams.get("cursor");
        if (cursor !== null) {
          if (cursor.length > 512) {
            sendJson(response, 400, { error: "Catalogue cursor is invalid." });
            return;
          }
          try {
            const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
            if (!decoded || typeof decoded.createdAt !== "string" || !uuid.test(decoded.id) ||
                !Number.isFinite(new Date(decoded.createdAt).getTime())) throw new Error("Invalid cursor");
            beforeCreatedAt = new Date(decoded.createdAt).toISOString();
            beforeId = decoded.id;
          } catch {
            sendJson(response, 400, { error: "Catalogue cursor is invalid." });
            return;
          }
        }
        const creatorView = creatorId === actorId;
        if (!creatorView) {
          const membership = await membershipRepository.getMembership({
            creatorId, memberId: actorId, now: new Date().toISOString(),
          });
          if (!membership?.active) {
            sendJson(response, 403, { error: "An active Creator Library membership is required." });
            return;
          }
        }
        const page = await catalogueRepository.listCatalogue({
          creatorId, viewerId: actorId, creatorView, limit, beforeCreatedAt, beforeId,
        });
        const nextCursor = page.nextCursor
          ? Buffer.from(JSON.stringify(page.nextCursor)).toString("base64url")
          : null;
        sendJson(response, 200, {
          creator: creatorView, assets: page.assets, hasMore: page.hasMore, nextCursor,
        });
        return;
      }

      const auditMatch = /^\/api\/creators\/([^/]+)\/access-audit$/.exec(new URL(request.url, "http://creator-library.invalid").pathname);
      if (auditMatch && request.method === "GET") {
        const token = readSupabaseBearerToken(request);
        if (!token) {
          sendJson(response, 401, { error: "A valid Supabase access token is required." });
          return;
        }
        let actorId;
        try { actorId = await verifyAccessToken(token); }
        catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 401;
          sendJson(response, status, { error: status === 503
            ? "Authentication verification is temporarily unavailable."
            : "Supabase access token is invalid or expired." });
          return;
        }
        let creatorId;
        try { creatorId = decodeURIComponent(auditMatch[1]); } catch {
          sendJson(response, 400, { error: "Creator ID is invalid." });
          return;
        }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(creatorId) ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i.test(actorId || "")) {
          sendJson(response, 400, { error: "Creator ID is invalid." });
          return;
        }
        if (actorId !== creatorId) {
          sendJson(response, 403, { error: "Only the creator can view their access audit." });
          return;
        }
        const limitValue = new URL(request.url, "http://creator-library.invalid").searchParams.get("limit");
        const before = new URL(request.url, "http://creator-library.invalid").searchParams.get("before");
        const limit = limitValue === null ? 50 : Number(limitValue);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
            (before !== null && !/^[1-9][0-9]*$/.test(before))) {
          sendJson(response, 400, { error: "Audit limit or cursor is invalid." });
          return;
        }
        const page = await accessRepository.listAccessAudit({ creatorId, before, limit });
        sendJson(response, 200, page);
        return;
      }
      if (await handleUpload(request, response)) return;
      sendJson(response, 404, { error: "Route not found." });
    } catch (error) {
      if (!response.headersSent) sendJson(response, Number.isInteger(error?.status) ? error.status : 500, { error: error?.status === 400 ? "A valid JSON object is required." : error?.status === 413 ? "Request body is too large." : "Creator Library gateway request failed." });
      else response.destroy();
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;

  async function verifyDatabaseRole() {
    const result = await pool.query(
      `SELECT pg_has_role(current_user, 'private_media_gateway', 'MEMBER') AS is_gateway_member,
              r.rolsuper, r.rolinherit, r.rolbypassrls
       FROM pg_roles AS r WHERE r.rolname = current_user`,
    );
    const role = result.rows?.[0];
    if (!role || role.is_gateway_member !== true || role.rolsuper !== false ||
        role.rolinherit !== false || role.rolbypassrls !== false) {
      throw new Error("Database login must be a dedicated NOINHERIT, NOBYPASSRLS member of private_media_gateway.");
    }
    return true;
  }

  let closing = false;
  let expiryTimer = null;
  async function close() {
    if (closing) return;
    closing = true;
    if (expiryTimer) clearInterval(expiryTimer);
    expiryTimer = null;
    if (server.listening) {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    if (ownsPool) await pool.end();
  }

  async function listen() {
    if (server.listening) return server.address();
    await verifyDatabaseRole();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (!expiryTimer) {
      const sweepExpiredUploads = () => {
        repository.expireUploadSessions({ batchSize: 100 }).catch(() => {
          // The durable queue is retried on the next sweep; no request path is blocked.
        });
      };
      sweepExpiredUploads();
      expiryTimer = setInterval(sweepExpiredUploads, 60_000);
      expiryTimer.unref?.();
    }
    return server.address();
  }

  return { server, pool, config, listen, close };
}
