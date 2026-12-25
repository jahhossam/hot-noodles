import http from "node:http";
import { sendMedia } from "./media-delivery.js";
import { createSupabaseAuthVerifier, readSupabaseBearerToken } from "./supabase-auth.js";
import { createLocalAuthTestVerifier } from "./local-auth-test-stub.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { assets, FIXED_NOW, identities, memberships, storageSeed, creatorProfiles, creatorLibraryCatalogue } from "./fixtures.js";
import { FileFixtureStorageAdapter, MemoryStorageAdapter } from "./storage.js";
import { SupabaseStorageAdapter } from "./supabase-storage.js";
import { createConfiguredSupabaseViewOnceStorage } from "./supabase-view-once-storage.js";
import { createInMemoryAccessRepository } from "./access-repository.js";
import { PostgresAccessRepository } from "./postgres-access-repository.js";
import { InMemoryViewOnceRepository } from "./view-once-repository.js";
import { PostgresViewOnceRepository } from "./postgres-view-once-repository.js";
import {
  HttpError,
  resolveDemoActor,
  getMembershipState,
} from "./policy.js";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 4179);
const SUPABASE_AUTH_MODE = process.env.SUPABASE_AUTH_MODE === "true";
const SUPABASE_AUTH_TEST_STUB = process.env.SUPABASE_AUTH_TEST_STUB === "true";
if (SUPABASE_AUTH_TEST_STUB && (!SUPABASE_AUTH_MODE || process.env.NODE_ENV !== "test")) {
  throw new Error("SUPABASE_AUTH_TEST_STUB requires SUPABASE_AUTH_MODE=true and NODE_ENV=test.");
}
const verifySupabaseAccessToken = SUPABASE_AUTH_MODE
  ? SUPABASE_AUTH_TEST_STUB
    ? createLocalAuthTestVerifier({
        ownerToken: process.env.SUPABASE_AUTH_TEST_OWNER_TOKEN,
        ownerId: process.env.SUPABASE_AUTH_TEST_OWNER_ID,
        viewerToken: process.env.SUPABASE_AUTH_TEST_VIEWER_TOKEN,
        viewerId: process.env.SUPABASE_AUTH_TEST_VIEWER_ID,
        secondViewerToken: process.env.SUPABASE_AUTH_TEST_SECOND_VIEWER_TOKEN,
        secondViewerId: process.env.SUPABASE_AUTH_TEST_SECOND_VIEWER_ID,
        nodeEnv: process.env.NODE_ENV,
      })
    : createSupabaseAuthVerifier({
        supabaseUrl: process.env.SUPABASE_AUTH_URL,
        publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
      })
  : null;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_VIEW_ONCE_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_COVER_BYTES = 512 * 1024;
const MAX_JSON_BYTES = 8 * 1024;
const UPLOAD_SESSION_TTL_MS = 30 * 60 * 1000;
const PLAYBACK_SESSION_IDLE_TTL_MS = 10 * 60 * 1000;
const PLAYBACK_SESSION_ABSOLUTE_TTL_MS = 60 * 60 * 1000;
const uploadSessions = new Map();
const downloadGrants = new Map();
const accessAudit = [];
const reports = new Map();
const MAX_REPORTS = 2000;

function resolveSupabaseTusEndpoint() {
  const configuredUrl = process.env.SUPABASE_URL || process.env.SUPABASE_AUTH_URL;
  if (!configuredUrl) return null;
  const endpoint = new URL(configuredUrl);
  if (endpoint.hostname.endsWith(".supabase.co")) {
    endpoint.hostname = endpoint.hostname.replace(/\.supabase\.co$/, ".storage.supabase.co");
  }
  endpoint.pathname = "/storage/v1/upload/resumable";
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint.toString();
}
let auditSequence = 0;
const MAX_AUDIT_EVENTS = 5000;
const viewOnceTestObjectKey = process.env.PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY || null;
if (viewOnceTestObjectKey && (!SUPABASE_AUTH_TEST_STUB ||
    !viewOnceTestObjectKey.startsWith("private/view-once-processed/"))) {
  throw new Error("PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY is restricted to the local Auth test stub and processed-object prefix.");
}
const viewOnceFixtureSeed = storageSeed.find(item => item.key === "fixture/view-once/clip-a");
const memoryStorage = new MemoryStorageAdapter([
  ...storageSeed,
  ...(viewOnceTestObjectKey && viewOnceFixtureSeed
    ? [{ key: viewOnceTestObjectKey, bytes: viewOnceFixtureSeed.bytes }]
    : []),
]);
const moderationPreviewStorage = process.env.VIEW_ONCE_MODERATION_PREVIEW_ENABLED === "true"
  ? createConfiguredSupabaseViewOnceStorage()
  : null;
const libraryObjectKey = process.env.PRIVATE_MEDIA_STORAGE_OBJECT_KEY || "fixture/creator-library/library-video-a";
const storage = process.env.STORAGE_ADAPTER === "supabase"
  ? new SupabaseStorageAdapter({
      supabaseUrl: process.env.SUPABASE_URL,
      secretKey: process.env.SUPABASE_STORAGE_SECRET_KEY,
      bucket: process.env.SUPABASE_STORAGE_BUCKET,
    })
  : new FileFixtureStorageAdapter(memoryStorage, {
      directory: process.env.MEDIA_FIXTURE_DIR || null,
      objects: { [libraryObjectKey]: "landscape-720p-audio-normalized.mp4" },
    });
const libraryAssetFixture = assets.find((asset) => asset.id === "library-video-a");
if (libraryAssetFixture) libraryAssetFixture.objectKey = libraryObjectKey;
const postgresTestCreatorId = process.env.PRIVATE_MEDIA_TEST_CREATOR_ID || null;
if (postgresTestCreatorId) {
  if (!SUPABASE_AUTH_TEST_STUB || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(postgresTestCreatorId)) {
    throw new Error("PRIVATE_MEDIA_TEST_CREATOR_ID is allowed only with the local Auth test stub and a valid UUID.");
  }
  identities.add(postgresTestCreatorId);
  const testMemberId = process.env.PRIVATE_MEDIA_TEST_MEMBER_ID || null;
  if (!testMemberId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(testMemberId)) {
    throw new Error("PRIVATE_MEDIA_TEST_MEMBER_ID must be a UUID in the local Auth test environment.");
  }
  identities.add(testMemberId);
  const testSecondViewerId = process.env.PRIVATE_MEDIA_TEST_SECOND_VIEWER_ID || null;
  if (testSecondViewerId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(testSecondViewerId)) {
      throw new Error("PRIVATE_MEDIA_TEST_SECOND_VIEWER_ID must be a UUID in the local Auth test environment.");
    }
    identities.add(testSecondViewerId);
  }
  const testClipId = process.env.PRIVATE_MEDIA_TEST_CLIP_ID || null;
  const testStatusId = process.env.PRIVATE_MEDIA_TEST_STATUS_ID || null;
  if (testClipId || testStatusId) {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!testClipId || !uuidPattern.test(testClipId) || !testStatusId || !uuidPattern.test(testStatusId)) {
      throw new Error("PostgreSQL View Once test clip and status IDs must both be UUIDs.");
    }
    const testViewOnceAsset = assets.find((asset) => asset.product === "view_once");
    const testMediaSeed = storageSeed.find((item) => item.key === "fixture/view-once/clip-a");
    if (!testViewOnceAsset || !testMediaSeed) throw new Error("PostgreSQL View Once test media fixture is unavailable.");
    const publishedAt = new Date(Date.now() - 60_000);
    testViewOnceAsset.id = testClipId;
    testViewOnceAsset.ownerId = postgresTestCreatorId;
    testViewOnceAsset.statusId = testStatusId;
    testViewOnceAsset.publishedAt = publishedAt;
    testViewOnceAsset.expiresAt = new Date(publishedAt.getTime() + 12 * 60 * 60 * 1000);
    testViewOnceAsset.lifecycleState = "published";
    testViewOnceAsset.durationMs = 5000;
    testViewOnceAsset.durationSeconds = 5;
    testViewOnceAsset.byteSize = testMediaSeed.bytes.length;
    testViewOnceAsset.sha256 = createHash("sha256").update(testMediaSeed.bytes).digest("hex");
    testViewOnceAsset.contentType = "application/octet-stream";
    testViewOnceAsset.objectKey = process.env.PRIVATE_MEDIA_TEST_VIEW_ONCE_OBJECT_KEY || testViewOnceAsset.objectKey;
  }
  const testAsset = assets.find((asset) => asset.id === "library-video-a");
  const testCatalogueEntry = creatorLibraryCatalogue.get("library-video-a");
  if (!testAsset || !testCatalogueEntry) throw new Error("PostgreSQL smoke-test media fixture is unavailable.");
  testAsset.ownerId = postgresTestCreatorId;
  testCatalogueEntry.creatorId = postgresTestCreatorId;
  creatorProfiles.set(postgresTestCreatorId, {
    ...creatorProfiles.get("owner-1"),
    creatorId: postgresTestCreatorId,
  });
}
const assetById = new Map(assets.map((asset) => [asset.id, asset]));
const viewOnceStatuses = new Map();
let databasePool = null;
const accessRepository = await (async () => {
  if (process.env.ACCESS_REPOSITORY !== "postgres") {
    return createInMemoryAccessRepository({ memberships: [...memberships.values()] });
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("ACCESS_REPOSITORY=postgres requires DATABASE_URL.");
  }
  if (!process.env.DATABASE_ROLE) {
    throw new Error("ACCESS_REPOSITORY=postgres requires DATABASE_ROLE; do not run the gateway as a database owner or BYPASSRLS role.");
  }
  const { Pool } = await import("pg");
  databasePool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  });
  await databasePool.query("SELECT 1");
  return new PostgresAccessRepository({ pool: databasePool, databaseRole: process.env.DATABASE_ROLE || null });
})();

const viewOnceRepository = process.env.ACCESS_REPOSITORY === "postgres"
  ? new PostgresViewOnceRepository({ pool: databasePool, databaseRole: process.env.DATABASE_ROLE || null })
  : new InMemoryViewOnceRepository();
if (process.env.ACCESS_REPOSITORY !== "postgres") {
  for (const asset of assets.filter(item => item.product === "view_once" && item.lifecycleState === "published")) {
    let statusId = viewOnceStatuses.get(asset.ownerId);
    if (!statusId) {
      const status = await viewOnceRepository.createStatus({
        statusId: randomUUID(), ownerId: asset.ownerId, now: asset.publishedAt.toISOString(),
      });
      statusId = status.id;
      viewOnceStatuses.set(asset.ownerId, statusId);
    }
    await viewOnceRepository.publishClip({
      statusId, ownerId: asset.ownerId, clipId: asset.id, objectKey: asset.objectKey,
      durationMs: (asset.durationSeconds || 10) * 1000, byteSize: asset.byteSize || 1,
      sha256: asset.sha256 || null, contentType: asset.contentType || "application/octet-stream",
      publishedAt: asset.publishedAt.toISOString(),
    });
  }
}

function viewOnceNow() {
  return process.env.ACCESS_REPOSITORY === "postgres" ? new Date() : FIXED_NOW;
}

function sendJson(response, status, payload, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  response.end(JSON.stringify(payload));
}

function sendHtml(response, status, html) {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self'; connect-src 'self'",
    "Referrer-Policy": "no-referrer",
  });
  response.end(html);
}

async function readBody(request, maximumBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maximumBytes) throw new HttpError(413, "Request body exceeds the local mock limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function readJson(request) {
  const bytes = await readBody(request, MAX_JSON_BYTES);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new HttpError(400, "A valid JSON request body is required.");
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}


function matchPath(pathname, expression) {
  const match = expression.exec(pathname);
  return match && match[1] ? decodeURIComponent(match[1]) : null;
}

function resolveActor(request) {
  return request.authenticatedActor || resolveDemoActor(request);
}

async function authenticateApiRequest(request) {
  if (!SUPABASE_AUTH_MODE) {
    request.authenticatedActor = resolveDemoActor(request);
    return;
  }
  const token = readSupabaseBearerToken(request);
  if (!token) throw new HttpError(401, "A Supabase bearer access token is required.");
  try {
    request.authenticatedActor = await verifySupabaseAccessToken(token);
  } catch (error) {
    throw new HttpError(error.status || 503, error.message || "Supabase Auth verification failed.");
  }
}

async function getOwnedUploadSession(request, sessionId, { allowExpired = false } = {}) {
  const actor = resolveActor(request);
  const session = uploadSessions.get(sessionId) ||
    await viewOnceRepository.getUploadSession({ sessionId, ownerId: actor });
  if (!session || session.ownerId !== actor) throw new HttpError(404, "Upload session not found.");
  const expired = session.state === "expired" ||
    (["created", "receiving", "uploaded"].includes(session.state) &&
      new Date(session.expiresAt).getTime() <= viewOnceNow().getTime());
  if (expired && !allowExpired) throw new HttpError(410, "Upload session expired.");
  return session;
}

function assetFromUploadSession(session) {
  return {
    id: session.assetId,
    objectKey: session.finalObjectKey,
    coverObjectKey: session.coverObjectKey || null,
    product: "view_once",
    ownerId: session.ownerId,
    statusId: session.statusId,
    publishedAt: session.publishedAt || null,
    expiresAt: null,
    removedAt: null,
    downloadsEnabled: false,
    durationMs: session.durationMs,
    durationSeconds: session.durationMs / 1000,
    byteSize: session.uploadedSize || session.expectedSize,
    sha256: session.actualSha256 || session.expectedSha256,
    contentType: session.contentType,
    lifecycleState: session.state === "published" ? "published"
      : session.state === "validated" ? "validation_passed"
      : session.state === "rejected" ? "rejected" : "awaiting_validation",
    validation: session.state === "validated" || session.state === "published" ? {
      checks: ["storage_object_exists", "byte_size_matches", "sha256_matches", "valid_mp4_container", "duration_within_bounds"],
      failures: [], mediaProbePerformed: false,
    } : undefined,
    rightsAttested: Boolean(session.rightsAttestedAt && session.rightsAttestedBy === session.ownerId),
    moderationStatus: session.moderationStatus || "pending_review",
  };
}

async function getOwnedAsset(request, assetId) {
  const actor = resolveActor(request);
  // View Once lifecycle fields (including rights attestation and moderation state)
  // must come from the durable upload-session record, never a stale cache snapshot.
  const uploadSession = await viewOnceRepository.getUploadSessionByAssetId({ assetId, ownerId: actor });
  if (uploadSession) {
    if (uploadSession.state === "published") return await viewOnceRepository.getClip(assetId);
    return assetFromUploadSession(uploadSession);
  }
  const inMemory = assetById.get(assetId);
  if (inMemory && inMemory.ownerId === actor) return inMemory;
  const publishedClip = await viewOnceRepository.getClip(assetId);
  return publishedClip?.ownerId === actor ? publishedClip : null;
}

function refreshAssetLifecycle(asset) {
  if (asset.lifecycleState === "published" &&
      asset.product === "view_once" &&
      asset.expiresAt &&
      new Date(asset.expiresAt) <= viewOnceNow()) {
    asset.lifecycleState = "expired";
  }
  return asset;
}

async function revokeAssetClaims(assetId) {
  const asset = assetById.get(assetId);
  if (asset?.product === "view_once") {
    await viewOnceRepository.removeClip({ ownerId: asset.ownerId, clipId: assetId, now: new Date().toISOString() });
  }
}

async function revokePlaybackSessions({ actorId = null, creatorId = null, assetId = null } = {}) {
  return accessRepository.revokePlaybackSessions({ actorId, creatorId, assetId, now: new Date().toISOString() });
}
function buildPlaybackSession({ actor, creatorId, assetId, now = new Date(), absoluteExpiresAt: inherited = null }) {
  const absolute = inherited ? new Date(inherited) : new Date(now.getTime() + PLAYBACK_SESSION_ABSOLUTE_TTL_MS);
  const expiry = new Date(Math.min(now.getTime() + PLAYBACK_SESSION_IDLE_TTL_MS, absolute.getTime()));
  return { id: randomUUID(), actorId: actor, creatorId, assetId, createdAt: now.toISOString(),
    lastActivityAt: now.toISOString(), expiresAt: expiry.toISOString(), absoluteExpiresAt: absolute.toISOString(),
    state: "active", purpose: "playback" };
}
async function createPlaybackSession(options) {
  const session = buildPlaybackSession(options);
  const cookie = issuePlaybackCookie(session);
  const created = await accessRepository.createAuthorizedPlaybackSession(session, new Date().toISOString());
  if (!created) throw new HttpError(403, "An active, unexpired membership for this creator is required.");
  return { session: created, cookie };
}

const PLAYBACK_COOKIE_NAME = "hn_playback";

function hashPlaybackToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function playbackCookiePath(session) {
  return "/media/library/" + encodeURIComponent(session.assetId) + "/sessions/" + encodeURIComponent(session.id);
}

function issuePlaybackCookie(session) {
  const token = randomBytes(32).toString("base64url");
  session.cookieHash = hashPlaybackToken(token);
  // The browser cookie may live for the absolute session lifetime; the server still enforces the shorter idle timeout on every request.
  const maxAge = Math.max(0, Math.floor((new Date(session.absoluteExpiresAt).getTime() - Date.now()) / 1000));
  return {
    token,
    header: PLAYBACK_COOKIE_NAME + "=" + token + "; Path=" + playbackCookiePath(session) +
      "; HttpOnly; SameSite=Lax; Max-Age=" + maxAge,
  };
}

function clearPlaybackCookie(session) {
  return PLAYBACK_COOKIE_NAME + "=; Path=" + playbackCookiePath(session) +
    "; HttpOnly; SameSite=Lax; Max-Age=0";
}

const VIEW_ONCE_API_COOKIE_NAME = "hn_view_once_api";
const VIEW_ONCE_MEDIA_COOKIE_NAME = "hn_view_once_media";

function viewOnceApiCookiePath(clipId) {
  return "/api/view-once/" + encodeURIComponent(clipId);
}

function viewOnceMediaCookiePath(clipId) {
  return "/media/view-once/" + encodeURIComponent(clipId);
}

function issueViewOnceCookies(clipId, token, maxAgeSeconds = 30) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return [
    VIEW_ONCE_API_COOKIE_NAME + "=" + token + "; Path=" + viewOnceApiCookiePath(clipId) +
      "; HttpOnly; SameSite=Lax; Max-Age=" + maxAgeSeconds + secure,
    VIEW_ONCE_MEDIA_COOKIE_NAME + "=" + token + "; Path=" + viewOnceMediaCookiePath(clipId) +
      "; HttpOnly; SameSite=Lax; Max-Age=" + maxAgeSeconds + secure,
  ];
}

function clearViewOnceCookies(clipId) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return [
    VIEW_ONCE_API_COOKIE_NAME + "=; Path=" + viewOnceApiCookiePath(clipId) +
      "; HttpOnly; SameSite=Lax; Max-Age=0" + secure,
    VIEW_ONCE_MEDIA_COOKIE_NAME + "=; Path=" + viewOnceMediaCookiePath(clipId) +
      "; HttpOnly; SameSite=Lax; Max-Age=0" + secure,
  ];
}

function readViewOnceCookie(request, cookieName) {
  const header = request.headers.cookie;
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === cookieName) {
      return part.slice(separator + 1).trim() || null;
    }
  }
  return null;
}

function readPlaybackCookie(request) {
  const header = request.headers.cookie;
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === PLAYBACK_COOKIE_NAME) {
      return part.slice(separator + 1).trim() || null;
    }
  }
  return null;
}

async function getCookiePlaybackSession(request, sessionId, assetId) {
  const session = await accessRepository.getPlaybackSession(sessionId);
  if (!session || session.assetId !== assetId) throw new HttpError(404, "Playback session not found.");
  const token = readPlaybackCookie(request);
  if (!token || !session.cookieHash || hashPlaybackToken(token) !== session.cookieHash) throw new HttpError(401, "A valid browser playback session cookie is required.");
  const now = new Date();
  const active = await accessRepository.authorizePlaybackRequest({ sessionId, actorId: session.actorId, assetId, now: now.toISOString(), idleTtlMs: PLAYBACK_SESSION_IDLE_TTL_MS });
  if (!active) throw new HttpError(410, "Playback session expired or revoked.");
  request.authenticatedActor = active.actorId;
  return active;
}

function createDownloadGrant({ actor, creatorId, assetId, now = new Date() }) {
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);
  const grant = { id, actorId: actor, creatorId, assetId, createdAt: now.toISOString(), expiresAt, state: "active", purpose: "download" };
  downloadGrants.set(id, grant);
  return grant;
}

function getActiveDownloadGrant(grantId, actor, now = new Date()) {
  const grant = downloadGrants.get(grantId);
  if (!grant || grant.actorId !== actor) throw new HttpError(404, "Download authorization not found.");
  if (grant.state !== "active") throw new HttpError(410, "Download authorization is no longer active.");
  if (grant.expiresAt <= now) { grant.state = "expired"; throw new HttpError(410, "Download authorization expired; request a new one."); }
  return grant;
}

function revokeDownloadGrants({ actorId = null, creatorId = null, assetId = null } = {}) {
  for (const grant of downloadGrants.values()) {
    if ((actorId === null || grant.actorId === actorId) && (creatorId === null || grant.creatorId === creatorId) && (assetId === null || grant.assetId === assetId)) {
      grant.state = "revoked"; grant.revokedAt = new Date().toISOString();
    }
  }
}
async function getActivePlaybackSession(sessionId, actor, now = new Date()) {
  const session = await accessRepository.getPlaybackSession(sessionId);
  if (!session || session.actorId !== actor) throw new HttpError(404, "Playback session not found.");
  if (session.state !== "active") throw new HttpError(410, "Playback session is no longer active.");
  if (new Date(session.expiresAt) <= now || new Date(session.absoluteExpiresAt) <= now) {
    await accessRepository.touchPlaybackSession({ sessionId, actorId: actor, now: now.toISOString(), idleTtlMs: PLAYBACK_SESSION_IDLE_TTL_MS });
    throw new HttpError(410, "Playback session expired; create a new session after reauthorization.");
  }
  return session;
}
async function authorizeCreatorLibraryFromRepository({ actor, asset, operation, now = FIXED_NOW }) {
  if (asset.product !== "creator_library" || asset.removedAt || !asset.publishedAt) throw new HttpError(404, "Media not found.");
  if (operation === "download" && !asset.downloadsEnabled) throw new HttpError(403, "Downloads are disabled for this video.");
  if (actor === asset.ownerId) return null;
  const membership = await accessRepository.getMembership(actor, asset.ownerId);
  if (getMembershipState(membership, now) !== "active") throw new HttpError(403, "An active, unexpired membership for this creator is required.");
  return membership;
}
function classifyAccessRequest(method, pathname) {
  let match;
  if (method === "GET" && (match = /^\/api\/creators\/([^/]+)\/library\/catalogue$/.exec(pathname))) return { creatorId: decodeURIComponent(match[1]), assetId: null, action: "catalogue_read" };
  if (method === "GET" && (match = /^\/api\/creators\/([^/]+)\/access-audit$/.exec(pathname))) return { creatorId: decodeURIComponent(match[1]), assetId: null, action: "audit_read" };
  if (method === "POST" && (match = /^\/api\/assets\/([^/]+)\/download-permission$/.exec(pathname))) return { creatorId: null, assetId: decodeURIComponent(match[1]), action: "download_permission_change" };
  if (method === "POST" && (match = /^\/api\/creators\/([^/]+)\/library\/([^/]+)\/downloads$/.exec(pathname))) return { creatorId: decodeURIComponent(match[1]), assetId: decodeURIComponent(match[2]), action: "download_authorization_issue" };
  if (method === "POST" && (match = /^\/api\/creators\/([^/]+)\/library\/([^/]+)\/playback-sessions$/.exec(pathname))) return { creatorId: decodeURIComponent(match[1]), assetId: decodeURIComponent(match[2]), action: "playback_session_create" };
  if ((method === "GET" || method === "HEAD") && (match = /^\/media\/library\/([^/]+)\/thumbnail$/.exec(pathname))) return { creatorId: null, assetId: decodeURIComponent(match[1]), action: "thumbnail_read" };
  if ((method === "GET" || method === "HEAD") && (match = /^\/media\/library\/([^/]+)\/downloads\/[^/]+$/.exec(pathname))) return { creatorId: null, assetId: decodeURIComponent(match[1]), action: "download_read" };
  if ((method === "GET" || method === "HEAD") && (match = /^\/media\/library\/([^/]+)\/sessions\/[^/]+$/.exec(pathname))) return { creatorId: null, assetId: decodeURIComponent(match[1]), action: "playback_read" };
  if (method === "POST" && (match = /^\/api\/playback-sessions\/([^/]+)\/renew$/.exec(pathname))) return { creatorId: null, assetId: null, action: "playback_session_renew", sessionId: decodeURIComponent(match[1]) };
  if (method === "DELETE" && (match = /^\/api\/playback-sessions\/([^/]+)$/.exec(pathname))) return { creatorId: null, assetId: null, action: "playback_session_revoke", sessionId: decodeURIComponent(match[1]) };
  return null;
}

function accessReasonCode(error) {
  if (error.status === 401) return "invalid_identity";
  if (error.status === 403 && /download/i.test(error.message)) return "download_not_permitted";
  if (error.status === 403) return "membership_or_entitlement_required";
  if (error.status === 404) return "resource_unavailable_or_not_found";
  if (error.status === 410) return "authorization_expired_or_revoked";
  if (error.status === 416) return "invalid_byte_range";
  if (error.status === 409) return "resource_state_conflict";
  if (error.status === 400) return "invalid_request";
  return "request_denied";
}

function recordAccessAudit(context, request, decision, status, reasonCode) {
  if (!context || context.action === "audit_read") return;
  const rawActor = request.authenticatedActor || request.headers["x-demo-user"];
  const asset = context.assetId ? assetById.get(context.assetId) : null;
  const creatorId = context.creatorId || asset?.ownerId || null;
  const event = {
    sequence: ++auditSequence,
    occurredAt: new Date().toISOString(),
    creatorId,
    assetId: context.assetId || null,
    actorId: typeof rawActor === "string" && identities.has(rawActor) ? rawActor : null,
    action: context.action,
    decision,
    reasonCode,
    httpStatus: status,
    method: request.method,
    rangeRequested: typeof request.headers.range === "string",
  };
  accessAudit.push(event);
  if (accessAudit.length > MAX_AUDIT_EVENTS) accessAudit.splice(0, accessAudit.length - MAX_AUDIT_EVENTS);
}
function ensureAssetNotPublished(asset) {
  if (asset.lifecycleState !== "published") {
    throw new HttpError(409, "Media is not published; validation and publishing are separate steps.");
  }
}

async function handle(request, response) {
  let auditContext = null;
  try {
    const url = new URL(request.url, "http://" + HOST + ":" + PORT);
    auditContext = classifyAccessRequest(request.method, url.pathname);
    const requiresBearerIdentity =
      (url.pathname.startsWith("/api/") && !/^\/api\/creators\/[^/]+\/library$/.test(url.pathname)) ||
      (SUPABASE_AUTH_TEST_STUB && url.pathname.startsWith("/__test/"));
    if (requiresBearerIdentity) await authenticateApiRequest(request);

    // Test-only lease expiry hook for PostgreSQL integration coverage. The startup
    // guard above prevents SUPABASE_AUTH_TEST_STUB from ever being enabled in production.
    if (SUPABASE_AUTH_TEST_STUB && request.method === "POST" &&
        url.pathname === "/__test/expire-view-once-claim") {
      if (process.env.ACCESS_REPOSITORY !== "postgres" || !databasePool) {
        throw new HttpError(409, "PostgreSQL test repository is required.");
      }
      const actor = resolveActor(request);
      const input = await readJson(request);
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!uuidPattern.test(input?.clipId || "") || !uuidPattern.test(input?.leaseId || "")) {
        throw new HttpError(400, "Valid clipId and leaseId UUIDs are required.");
      }
      const expired = await databasePool.query(
        `UPDATE private_media.view_once_claims
         SET lease_expires_at = now() - interval '1 minute'
         WHERE viewer_id = $1 AND clip_id = $2 AND lease_id = $3 AND state = 'reserved'
         RETURNING viewer_id`,
        [actor, input.clipId, input.leaseId],
      );
      if (!expired.rowCount) throw new HttpError(409, "The current viewer lease could not be expired.");
      return sendJson(response, 200, { expired: true });
    }

    if (request.method === "GET" && url.pathname === "/__local/player") {
      const actor = url.searchParams.get("actor") || "member-1";
      const creatorId = url.searchParams.get("creator") || "owner-1";
      const assetId = url.searchParams.get("asset") || "library-video-a";
      if (!identities.has(actor) || !creatorProfiles.has(creatorId) ||
          !creatorLibraryCatalogue.has(assetId) ||
          creatorLibraryCatalogue.get(assetId).creatorId !== creatorId) {
        throw new HttpError(400, "Unknown local demo player identity or media item.");
      }
      const config = JSON.stringify({ actor, creatorId, assetId }).replace(/</g, "\\u003c");
      return sendHtml(response, 200, `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Local Creator Library player</title>
<style>body{font:16px system-ui;margin:24px;background:#111;color:#fff}video{display:block;width:min(100%,900px);max-height:75vh;background:#000;margin-top:16px}#status{color:#bbb}</style>
<h1>Local Creator Library player</h1><p id="status">Creating a protected playback session…</p>
<video id="player" controls playsinline preload="metadata"></video>
<script>
(async () => {
  const config = ${config};
  const status = document.getElementById("status");
  try {
    const response = await fetch("/api/creators/" + encodeURIComponent(config.creatorId) +
      "/library/" + encodeURIComponent(config.assetId) + "/playback-sessions", {
        method: "POST", headers: { "X-Demo-User": config.actor }
      });
    if (!response.ok) throw new Error("Session creation failed (" + response.status + ").");
    const session = await response.json();
    const player = document.getElementById("player");
    player.src = session.playbackPath;
    player.load();
    status.textContent = "Session ready. The native video element now requests media and Range bytes using the HttpOnly cookie; no custom media-request header is attached.";
  } catch (error) {
    status.textContent = error.message;
  }
})();
</script></html>`);
    }

    if (SUPABASE_AUTH_TEST_STUB && request.method === "GET" && url.pathname === "/auth/v1/user") {
      if (request.headers.apikey !== process.env.SUPABASE_PUBLISHABLE_KEY) {
        return sendJson(response, 401, { error: "Invalid local test publishable key." });
      }
      const token = readSupabaseBearerToken(request);
      const parts = typeof token === "string" ? token.split(".") : [];
      if (parts.length !== 3 || parts[2] !== "local-test-signature") {
        return sendJson(response, 401, { error: "Invalid local test access token." });
      }
      try {
        const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        const knownFixtureIdentity = ["member-1", "expired-member-1"].includes(claims.sub);
        const uuidTestIdentity = typeof claims.sub === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claims.sub);
        if (typeof claims.sub !== "string" || claims.exp <= Math.floor(Date.now() / 1000) ||
            (!knownFixtureIdentity && !uuidTestIdentity)) {
          return sendJson(response, 401, { error: "Expired or unknown local test identity." });
        }
        return sendJson(response, 200, {
          id: claims.sub,
          user_metadata: { role: "owner", local_test_only: true },
        });
      } catch {
        return sendJson(response, 401, { error: "Invalid local test token claims." });
      }
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return sendJson(response, 200, {
        status: "local-mock-only",
        fixedClock: FIXED_NOW.toISOString(),
        productionConnected: false,
        accessRepository: process.env.ACCESS_REPOSITORY === "postgres" ? "postgresql-local-poc" : "in-memory-local-mock",
        storageProvider: process.env.MEDIA_FIXTURE_DIR ? "file-fixture-plus-memory-adapter" : "memory-adapter",
        uploadLimitBytes: MAX_UPLOAD_BYTES,
      });
    }

    if (request.method === "POST" && url.pathname === "/api/uploads") {
      const actor = resolveActor(request);
      const input = await readJson(request);
      if (!input || !["view_once", "creator_library"].includes(input.product)) {
        throw new HttpError(400, "product must be view_once or creator_library.");
      }
      const tusEndpoint = input.product === "view_once" &&
        process.env.STORAGE_ADAPTER === "supabase" &&
        process.env.ACCESS_REPOSITORY === "postgres" && !SUPABASE_AUTH_TEST_STUB
        ? resolveSupabaseTusEndpoint() : null;
      const useTus = Boolean(tusEndpoint);
      const bucketName = process.env.SUPABASE_STORAGE_BUCKET || "private-media";
      if (useTus && bucketName !== "private-media") {
        throw new HttpError(503, "View Once TUS uploads require the private-media bucket policy.");
      }
      const maximumUploadBytes = useTus ? MAX_VIEW_ONCE_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
      if (!Number.isSafeInteger(input.expectedSize) || input.expectedSize < 1 ||
          input.expectedSize > maximumUploadBytes) {
        throw new HttpError(400, "expectedSize exceeds the configured upload safety ceiling.");
      }
      if (typeof input.expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(input.expectedSha256)) {
        throw new HttpError(400, "expectedSha256 must be a 64-character SHA-256 hex digest.");
      }
      if (input.product === "view_once") {
        const requestedDurationMs = Number.isInteger(input.durationMs)
          ? input.durationMs
          : Number.isFinite(input.durationSeconds) ? Math.round(input.durationSeconds * 1000) : 0;
        if (!Number.isInteger(requestedDurationMs) || requestedDurationMs < 1 || requestedDurationMs > 10_000) {
          throw new HttpError(400, "View Once duration must be between 1 ms and 10000 ms.");
        }
      }
      if (input.product === "creator_library" &&
          (!Number.isInteger(input.durationSeconds) || input.durationSeconds < 1 || input.durationSeconds > 3600)) {
        throw new HttpError(400, "Creator Library durationSeconds must be between 1 and 3600.");
      }

      const sessionId = randomUUID();
      const now = viewOnceNow();
      const expiresAt = new Date(now.getTime() + UPLOAD_SESSION_TTL_MS);

      if (input.product === "view_once") {
        const durationMs = Number.isInteger(input.durationMs)
          ? input.durationMs
          : input.durationSeconds * 1000;
        if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 10_000) {
          throw new HttpError(400, "View Once durationMs must be between 1 and 10000.");
        }
        const contentType = input.contentType || "video/mp4";
        if (contentType !== "video/mp4") throw new HttpError(415, "View Once uploads must be MP4.");
        let statusId = viewOnceStatuses.get(actor);
        if (!statusId) {
          const status = await viewOnceRepository.createStatus({
            statusId: randomUUID(), ownerId: actor, now: now.toISOString(),
          });
          if (!status) throw new HttpError(409, "Could not create the owner's View Once status.");
          statusId = status.id;
          viewOnceStatuses.set(actor, statusId);
        }
        const assetId = randomUUID();
        const stagingKey = "staging/view-once/" + sessionId;
        storage.createStagingObject(stagingKey);
        const session = await viewOnceRepository.createUploadSession({
          sessionId, assetId, ownerId: actor, statusId,
          expectedSize: input.expectedSize,
          expectedSha256: input.expectedSha256.toLowerCase(),
          durationMs, contentType, stagingObjectKey: stagingKey,
          now: now.toISOString(), expiresAt: expiresAt.toISOString(),
        });
        if (!session) throw new HttpError(409, "The owner's View Once status is unavailable.");
        return sendJson(response, 201, {
          sessionId, state: session.state,
          uploadMethod: useTus ? "TUS" : "PUT",
          tusEndpoint,
          bucketName,
          objectName: stagingKey,
          completePath: "/api/uploads/" + sessionId + "/complete",
          uploadPath: "/api/uploads/" + sessionId,
          coverPath: "/api/uploads/" + sessionId + "/cover",
          finalizePath: "/api/uploads/" + sessionId + "/finalize",
          maximumBytes: maximumUploadBytes, expiresAt: session.expiresAt,
        });
      }

      const stagingKey = "staging/" + randomUUID();
      storage.createStagingObject(stagingKey);
      const session = {
        id: sessionId,
        ownerId: actor,
        product: input.product,
        expectedSize: input.expectedSize,
        expectedSha256: input.expectedSha256.toLowerCase(),
        durationSeconds: input.durationSeconds,
        state: "created",
        stagingKey,
        createdAt: now.toISOString(),
        expiresAt,
        assetId: null,
      };
      uploadSessions.set(sessionId, session);
      return sendJson(response, 201, {
        sessionId,
        state: session.state,
        uploadMethod: "PUT",
        uploadPath: "/api/uploads/" + sessionId,
        finalizePath: "/api/uploads/" + sessionId + "/finalize",
        maximumBytes: MAX_UPLOAD_BYTES,
        expiresAt: session.expiresAt.toISOString(),
      });
    }

    if (request.method === "PUT") {
      const sessionId = matchPath(url.pathname, /^\/api\/uploads\/([^/]+)$/);
      if (sessionId) {
        const session = await getOwnedUploadSession(request, sessionId);
        const isViewOnce = session.product === "view_once";
        if (session.state !== "created") throw new HttpError(409, "This upload session cannot accept another upload.");
        // A database compare-and-set reserves durable sessions before reading bytes.
        if (isViewOnce) {
          const reserved = await viewOnceRepository.transitionUploadSession({
            sessionId, ownerId: session.ownerId, fromState: "created", toState: "receiving",
            now: viewOnceNow().toISOString(),
          });
          if (!reserved) throw new HttpError(409, "This upload session is already being used or is unavailable.");
        } else {
          session.state = "receiving";
        }
        let bytes;
        try {
          bytes = await readBody(request, MAX_UPLOAD_BYTES);
          if (bytes.length !== session.expectedSize) {
            if (isViewOnce) {
              await viewOnceRepository.transitionUploadSession({
                sessionId, ownerId: session.ownerId, fromState: "receiving", toState: "rejected",
                now: viewOnceNow().toISOString(),
              });
            } else session.state = "rejected";
            await Promise.resolve(storage.deleteStagingObject(session.stagingObjectKey || session.stagingKey)).catch(() => {});
            throw new HttpError(400, "Uploaded byte count does not match expectedSize.");
          }
          const stagingKey = session.stagingObjectKey || session.stagingKey;
          const result = await storage.writeStagingObject(stagingKey, bytes, MAX_UPLOAD_BYTES, session.contentType || "video/mp4");
          const actualSha256 = sha256(bytes);
          if (result.size !== session.expectedSize || actualSha256 !== session.expectedSha256) {
            await Promise.resolve(storage.deleteStagingObject(stagingKey)).catch(() => {});
            if (isViewOnce) {
              await viewOnceRepository.transitionUploadSession({
                sessionId, ownerId: session.ownerId, fromState: "receiving", toState: "rejected",
                now: viewOnceNow().toISOString(),
              });
            } else session.state = "rejected";
            throw new HttpError(422, "Staged byte count or checksum mismatch; staging data was discarded.");
          }
          if (isViewOnce) {
            const uploaded = await viewOnceRepository.transitionUploadSession({
              sessionId, ownerId: session.ownerId, fromState: "receiving", toState: "uploaded",
              patch: { uploadedSize: result.size, actualSha256 },
              now: viewOnceNow().toISOString(),
            });
            if (!uploaded) throw new HttpError(409, "Upload session changed before finalization.");
          } else {
            session.state = "uploaded";
            session.uploadedSize = result.size;
            session.actualSha256 = actualSha256;
          }
          return sendJson(response, 200, {
            sessionId, state: "uploaded", uploadedSize: result.size, checksumMatches: true,
          });
        } catch (error) {
          if (isViewOnce) {
            await viewOnceRepository.transitionUploadSession({
              sessionId, ownerId: session.ownerId, fromState: "receiving", toState: "created",
              now: viewOnceNow().toISOString(),
            }).catch(() => {});
          } else if (session.state === "receiving") session.state = "created";
          throw error;
        }
      }
    }

    if (request.method === "POST") {
      const attestSessionId = matchPath(url.pathname, /^\/api\/uploads\/([^/]+)\/attest-rights$/);
      if (attestSessionId) {
        const session = await getOwnedUploadSession(request, attestSessionId);
        if (session.product !== "view_once") throw new HttpError(404, "View Once upload session not found.");
        const attested = await viewOnceRepository.attestUploadRights({
          sessionId: session.id, ownerId: session.ownerId, now: viewOnceNow().toISOString(),
        });
        if (!attested) throw new HttpError(409, "Rights attestation is available only once, before the upload begins.");
        return sendJson(response, 200, {
          sessionId: attested.id,
          rightsAttested: Boolean(attested.rightsAttestedAt && attested.rightsAttestedBy === attested.ownerId),
          rightsAttestedAt: attested.rightsAttestedAt,
        });
      }
    }

    if (request.method === "POST") {
      const completeSessionId = matchPath(url.pathname, /^\/api\/uploads\/([^/]+)\/complete$/);
      if (completeSessionId) {
        let session = await getOwnedUploadSession(request, completeSessionId);
        if (session.product !== "view_once") throw new HttpError(404, "View Once upload session not found.");
        if (["uploaded", "finalizing", "finalized", "processed", "validated", "published"].includes(session.state)) {
          return sendJson(response, 200, {
            sessionId: session.id, state: session.state,
            uploadedSize: session.uploadedSize, checksumMatches: true,
          });
        }
        if (!["created", "receiving"].includes(session.state)) {
          throw new HttpError(409, "This upload session cannot be completed.");
        }
        if (session.state === "created") {
          const reserved = await viewOnceRepository.transitionUploadSession({
            sessionId: session.id, ownerId: session.ownerId,
            fromState: "created", toState: "receiving",
            now: viewOnceNow().toISOString(),
          });
          if (!reserved) throw new HttpError(409, "This upload session is already being finalized.");
          session = reserved;
        }

        const stagingKey = session.stagingObjectKey || session.stagingKey;
        const metadata = await storage.getStagingMetadata(stagingKey);
        if (!metadata) {
          await viewOnceRepository.transitionUploadSession({
            sessionId: session.id, ownerId: session.ownerId,
            fromState: "receiving", toState: "created",
            now: viewOnceNow().toISOString(),
          }).catch(() => {});
          throw new HttpError(409, "The resumable upload is not complete yet.");
        }
        if (!Number.isSafeInteger(metadata.size) || metadata.size !== session.expectedSize ||
            metadata.size > MAX_VIEW_ONCE_UPLOAD_BYTES) {
          await viewOnceRepository.transitionUploadSession({
            sessionId: session.id, ownerId: session.ownerId,
            fromState: "receiving", toState: "rejected",
            now: viewOnceNow().toISOString(),
          });
          await Promise.resolve(storage.deleteStagingObject(stagingKey)).catch(() => {});
          throw new HttpError(422, "Completed upload size does not match the reserved session.");
        }

        const facts = await storage.hashStagingObject(stagingKey, MAX_VIEW_ONCE_UPLOAD_BYTES);
        if (facts.size !== session.expectedSize || facts.sha256 !== session.expectedSha256) {
          await viewOnceRepository.transitionUploadSession({
            sessionId: session.id, ownerId: session.ownerId,
            fromState: "receiving", toState: "rejected",
            now: viewOnceNow().toISOString(),
          });
          await Promise.resolve(storage.deleteStagingObject(stagingKey)).catch(() => {});
          throw new HttpError(422, "Completed upload checksum mismatch; staging data was discarded.");
        }
        const uploaded = await viewOnceRepository.transitionUploadSession({
          sessionId: session.id, ownerId: session.ownerId,
          fromState: "receiving", toState: "uploaded",
          patch: { uploadedSize: facts.size, actualSha256: facts.sha256 },
          now: viewOnceNow().toISOString(),
        });
        if (!uploaded) {
          const current = await getOwnedUploadSession(request, session.id);
          if (current?.state === "uploaded") {
            return sendJson(response, 200, {
              sessionId: session.id, state: "uploaded",
              uploadedSize: current.uploadedSize, checksumMatches: true,
            });
          }
          throw new HttpError(409, "Upload session changed while verifying the completed TUS upload.");
        }
        return sendJson(response, 200, {
          sessionId: session.id, state: "uploaded",
          uploadedSize: facts.size, checksumMatches: true,
        });
      }
    }

    if (request.method === "POST") {
      const coverSessionId = matchPath(url.pathname, /^\/api\/uploads\/([^/]+)\/cover$/);
      if (coverSessionId) {
        const session = await getOwnedUploadSession(request, coverSessionId);
        if (session.product !== "view_once") throw new HttpError(404, "View Once upload session not found.");
        if (session.state !== "uploaded") throw new HttpError(409, "Upload the video before attaching its cover frame.");
        if (request.headers["content-type"] !== "image/jpeg") throw new HttpError(415, "Cover frame must be JPEG.");
        const bytes = await readBody(request, MAX_COVER_BYTES);
        if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
          throw new HttpError(415, "Cover frame is not a valid JPEG image.");
        }
        const coverStagingKey = "staging/view-once-covers/" + coverSessionId + "/" + randomUUID() + ".jpg";
        storage.createStagingObject(coverStagingKey);
        const stored = await storage.writeStagingObject(coverStagingKey, bytes, MAX_COVER_BYTES, "image/jpeg");
        if (stored.size !== bytes.length) {
          await Promise.resolve(storage.deleteStagingObject(coverStagingKey)).catch(() => {});
          throw new HttpError(422, "Cover frame byte count mismatch.");
        }
        const updated = await viewOnceRepository.transitionUploadSession({
          sessionId: coverSessionId, ownerId: session.ownerId,
          fromState: "uploaded", toState: "uploaded",
          patch: { coverStagingObjectKey: coverStagingKey },
          now: viewOnceNow().toISOString(),
        });
        if (!updated) {
          await Promise.resolve(storage.deleteStagingObject(coverStagingKey)).catch(() => {});
          throw new HttpError(409, "Upload session changed while attaching the cover frame.");
        }
        if (session.coverStagingObjectKey || session.coverStagingKey) {
          await Promise.resolve(storage.deleteStagingObject(session.coverStagingObjectKey || session.coverStagingKey)).catch(() => {});
        }
        return sendJson(response, 201, { sessionId: coverSessionId, coverUploaded: true });
      }
    }

    if (request.method === "DELETE") {
      const cancelUploadId = matchPath(url.pathname, /^\/api\/uploads\/([^/]+)$/);
      if (cancelUploadId) {
        // Expired sessions must remain owner-cancellable so their private
        // staging bytes can still be removed after upload authorization ends.
        const session = await getOwnedUploadSession(request, cancelUploadId, { allowExpired: true });
        if (session.product !== "view_once") throw new HttpError(404, "View Once upload session not found.");
        if (!["cancelled", "expired"].includes(session.state)) {
          if (!["created", "receiving", "uploaded"].includes(session.state)) {
            throw new HttpError(409, "This upload can no longer be cancelled.");
          }
          const cancelled = await viewOnceRepository.transitionUploadSession({
            sessionId: session.id, ownerId: session.ownerId,
            fromState: session.state, toState: "cancelled",
            now: viewOnceNow().toISOString(),
          });
          if (!cancelled) throw new HttpError(409, "Upload session changed before cancellation.");
        }

        // Repeated DELETE requests retry storage cleanup after a transient
        // provider failure. The database state is already cancelled, so a
        // failed cleanup never restores upload authorization.
        try {
          await storage.deleteStagingObject(session.stagingObjectKey || session.stagingKey);
          if (session.coverStagingObjectKey || session.coverStagingKey) {
            await storage.deleteStagingObject(session.coverStagingObjectKey || session.coverStagingKey);
          }
        } catch {
          throw new HttpError(503, "Upload is cancelled, but storage cleanup failed. Retry cancellation to finish cleanup.");
        }
        return sendJson(response, 200, { sessionId: session.id, state: "cancelled", cleanupComplete: true });
      }

      const removeAssetId = matchPath(url.pathname, /^\/api\/assets\/([^/]+)$/);
      if (removeAssetId) {
        const actor = resolveActor(request);
        const asset = assetById.get(removeAssetId);
        if (!asset || asset.ownerId !== actor) throw new HttpError(404, "Asset not found.");
        if (asset.lifecycleState === "removed") {
          return sendJson(response, 200, { assetId: asset.id, lifecycleState: asset.lifecycleState, removedAt: asset.removedAt });
        }
        asset.removedAt = new Date(FIXED_NOW);
        asset.lifecycleState = "removed";
        await revokeAssetClaims(asset.id);
        await revokePlaybackSessions({ assetId: asset.id });
        revokeDownloadGrants({ assetId: asset.id });
        return sendJson(response, 200, {
          assetId: asset.id,
          lifecycleState: asset.lifecycleState,
          removedAt: asset.removedAt,
          storageCleanup: "deferred",
          note: "New media requests are denied immediately; stored bytes remain for a later cleanup worker.",
        });
      }
    }


    const publicLibraryMatch = request.method === "GET" ? /^\/api\/creators\/([^/]+)\/library$/.exec(url.pathname) : null;
    if (publicLibraryMatch) {
      const creatorId = decodeURIComponent(publicLibraryMatch[1]);
      const creator = creatorProfiles.get(creatorId);
      if (!creator || !creator.libraryEnabled) throw new HttpError(404, "Creator library not found.");
      let viewerMembership = null;
      try {
        const actor = resolveActor(request);
        const membership = await accessRepository.getMembership(actor, creatorId);
        viewerMembership = actor === creatorId ? "owner" : membership ? getMembershipState(membership) : "none";
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 401) throw error;
      }
      return sendJson(response, 200, {
        creator: { creatorId: creator.creatorId, displayName: creator.displayName, bio: creator.bio },
        library: { enabled: true, access: "active_membership_required", viewerMembership, catalogueAvailable: viewerMembership === "active" || viewerMembership === "owner" },
        note: "Public discovery reveals no protected video titles, descriptions, durations, item counts or thumbnails.",
      });
    }


    const pendingMediaQueueMatch = request.method === "GET"
      ? /^\/api\/moderation\/creator-library\/pending$/.exec(url.pathname)
      : null;
    if (pendingMediaQueueMatch) {
      const actor = resolveActor(request);
      if (actor !== "moderator-1") throw new HttpError(404, "Moderation queue not found.");
      const pending = assets.filter(asset => asset.product === "creator_library" &&
        asset.lifecycleState === "validation_passed" && asset.moderationStatus === "pending_review")
        .map(asset => ({
          assetId: asset.id, creatorId: asset.ownerId, durationSeconds: asset.durationSeconds,
          byteSize: asset.byteSize, submittedAt: asset.moderationSubmittedAt,
          validation: asset.validation, moderationStatus: asset.moderationStatus,
        }));
      return sendJson(response, 200, { items: pending, total: pending.length });
    }

    const reviewMediaMatch = request.method === "POST"
      ? /^\/api\/moderation\/creator-library\/([^/]+)\/review$/.exec(url.pathname)
      : null;
    if (reviewMediaMatch) {
      const actor = resolveActor(request);
      if (actor !== "moderator-1") throw new HttpError(404, "Moderation item not found.");
      const asset = assetById.get(decodeURIComponent(reviewMediaMatch[1]));
      if (!asset || asset.product !== "creator_library" || asset.lifecycleState !== "validation_passed") {
        throw new HttpError(404, "Pending Creator Library item not found.");
      }
      if (asset.moderationStatus !== "pending_review") {
        throw new HttpError(409, "This media item has already received a moderation decision.");
      }
      const input = await readJson(request);
      if (!["approved", "rejected"].includes(input?.decision)) {
        throw new HttpError(400, "decision must be approved or rejected.");
      }
      if (input.note !== undefined && (typeof input.note !== "string" || input.note.trim().length > 1000)) {
        throw new HttpError(400, "note must be a string of at most 1,000 characters.");
      }
      asset.moderationStatus = input.decision;
      asset.moderationReviewedAt = new Date().toISOString();
      asset.moderationReviewedBy = actor;
      asset.moderationDecisionNote = input.note?.trim() || null;
      return sendJson(response, 200, {
        assetId: asset.id, lifecycleState: asset.lifecycleState,
        moderationStatus: asset.moderationStatus,
        reviewedAt: asset.moderationReviewedAt,
        note: "A rejected item cannot be published. This local workflow does not inspect real media bytes."
      });
    }

    const createReportMatch = request.method === "POST"
      ? /^\/api\/creators\/([^/]+)\/library\/([^/]+)\/reports$/.exec(url.pathname)
      : null;
    if (createReportMatch) {
      const actor = resolveActor(request);
      const creatorId = decodeURIComponent(createReportMatch[1]);
      const assetId = decodeURIComponent(createReportMatch[2]);
      const asset = assetById.get(assetId);
      const item = creatorLibraryCatalogue.get(assetId);
      if (!asset || !item || item.creatorId !== creatorId || asset.ownerId !== creatorId ||
          asset.product !== "creator_library") {
        throw new HttpError(404, "Creator Library video not found.");
      }
      const input = await readJson(request);
      const categories = ["copyright_or_rights", "privacy_or_consent", "harmful_or_illegal_content", "impersonation_or_fraud", "other"];
      if (!input || !categories.includes(input.category)) {
        throw new HttpError(400, "A supported report category is required.");
      }
      if (typeof input.explanation !== "string" || input.explanation.trim().length < 20 || input.explanation.trim().length > 2000) {
        throw new HttpError(400, "explanation must contain 20 to 2,000 characters.");
      }
      const evidenceReferences = input.evidenceReferences === undefined ? [] : input.evidenceReferences;
      if (!Array.isArray(evidenceReferences) || evidenceReferences.length > 5 ||
          evidenceReferences.some(value => typeof value !== "string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(value))) {
        throw new HttpError(400, "evidenceReferences must contain at most five internal reference IDs.");
      }
      if (reports.size >= MAX_REPORTS) throw new HttpError(503, "Local report capacity reached.");
      const duplicate = [...reports.values()].find(report =>
        report.reporterId === actor && report.assetId === assetId &&
        ["submitted", "triaged"].includes(report.status));
      if (duplicate) {
        return sendJson(response, 200, { reportId: duplicate.id, status: duplicate.status, duplicate: true,
          note: "An open report for this video already exists for this reporter." });
      }
      const report = {
        id: randomUUID(), creatorId, assetId, reporterId: actor,
        category: input.category, explanation: input.explanation.trim(),
        evidenceReferences: [...new Set(evidenceReferences)],
        status: "submitted", submittedAt: new Date().toISOString(),
        reviewedAt: null, reviewedBy: null, resolutionAction: null,
        internalReviewNote: null, reporterMessage: null, reviewHistory: [],
      };
      reports.set(report.id, report);
      return sendJson(response, 201, {
        reportId: report.id, status: report.status, submittedAt: report.submittedAt,
        note: "Private report received. Only the reporter and authorized platform moderators can view its status; the creator is not notified of the reporter's identity."
      });
    }

    const reporterReportMatch = request.method === "GET"
      ? /^\/api\/reports\/([^/]+)$/.exec(url.pathname)
      : null;
    if (reporterReportMatch) {
      const actor = resolveActor(request);
      const report = reports.get(decodeURIComponent(reporterReportMatch[1]));
      if (!report || report.reporterId !== actor) throw new HttpError(404, "Report not found.");
      return sendJson(response, 200, {
        reportId: report.id, creatorId: report.creatorId, assetId: report.assetId,
        category: report.category, status: report.status, submittedAt: report.submittedAt,
        reviewedAt: report.reviewedAt, reporterMessage: report.reporterMessage,
        note: "Only your own report status is shown. Internal moderation notes and reviewer identity are private."
      });
    }

    const moderationQueueMatch = request.method === "GET"
      ? /^\/api\/moderation\/reports$/.exec(url.pathname)
      : null;
    if (moderationQueueMatch) {
      const actor = resolveActor(request);
      if (actor !== "moderator-1") throw new HttpError(404, "Moderation queue not found.");
      const status = url.searchParams.get("status");
      const allowedStatuses = ["submitted", "triaged", "actioned", "dismissed"];
      if (status && !allowedStatuses.includes(status)) throw new HttpError(400, "Unsupported report status filter.");
      const requestedLimit = Number(url.searchParams.get("limit") || 50);
      if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) throw new HttpError(400, "limit must be an integer from 1 to 100.");
      const matching = [...reports.values()].filter(report => !status || report.status === status)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      return sendJson(response, 200, { reports: matching.slice(0, requestedLimit).map(report => ({
        reportId: report.id, creatorId: report.creatorId, assetId: report.assetId,
        reporterId: report.reporterId, category: report.category, explanation: report.explanation,
        evidenceReferences: report.evidenceReferences, status: report.status,
        submittedAt: report.submittedAt, reviewedAt: report.reviewedAt,
        resolutionAction: report.resolutionAction, internalReviewNote: report.internalReviewNote,
        reporterMessage: report.reporterMessage, reviewHistory: report.reviewHistory,
      })), totalMatching: matching.length, limit: requestedLimit });
    }

    const moderationReportMatch = /^\/api\/moderation\/reports\/([^/]+)$/.exec(url.pathname);
    if (request.method === "GET" && moderationReportMatch) {
      const actor = resolveActor(request);
      if (actor !== "moderator-1") throw new HttpError(404, "Moderation report not found.");
      const report = reports.get(decodeURIComponent(moderationReportMatch[1]));
      if (!report) throw new HttpError(404, "Moderation report not found.");
      return sendJson(response, 200, report);
    }

    const reviewReportMatch = request.method === "POST"
      ? /^\/api\/moderation\/reports\/([^/]+)\/review$/.exec(url.pathname)
      : null;
    if (reviewReportMatch) {
      const actor = resolveActor(request);
      if (actor !== "moderator-1") throw new HttpError(404, "Moderation report not found.");
      const report = reports.get(decodeURIComponent(reviewReportMatch[1]));
      if (!report) throw new HttpError(404, "Moderation report not found.");
      const input = await readJson(request);
      const nextStatus = input?.status;
      if (!["triaged", "actioned", "dismissed"].includes(nextStatus)) {
        throw new HttpError(400, "status must be triaged, actioned or dismissed.");
      }
      if (report.status === "actioned" || report.status === "dismissed" ||
          (nextStatus === "triaged" && report.status !== "submitted")) {
        throw new HttpError(409, "This report cannot make that status transition in the local workflow.");
      }
      if (nextStatus === "actioned" && !["no_content_change", "content_removed", "referred_for_follow_up"].includes(input.resolutionAction)) {
        throw new HttpError(400, "An actioned report requires a supported resolutionAction.");
      }
      if (input.internalReviewNote !== undefined &&
          (typeof input.internalReviewNote !== "string" || input.internalReviewNote.length > 2000)) {
        throw new HttpError(400, "internalReviewNote must be a string of at most 2,000 characters.");
      }
      if (input.reporterMessage !== undefined &&
          (typeof input.reporterMessage !== "string" || input.reporterMessage.length > 500)) {
        throw new HttpError(400, "reporterMessage must be a string of at most 500 characters.");
      }
      if (nextStatus === "actioned" && input.resolutionAction === "content_removed") {
        const asset = assetById.get(report.assetId);
        if (asset && asset.lifecycleState !== "removed") {
          asset.lifecycleState = "removed";
          asset.moderationStatus = "removed";
          asset.removedAt = new Date(FIXED_NOW);
          await revokeAssetClaims(asset.id);
          await revokePlaybackSessions({ assetId: asset.id });
          revokeDownloadGrants({ assetId: asset.id });
        }
      }
      const previousStatus = report.status;
      report.status = nextStatus;
      report.reviewedAt = new Date().toISOString();
      report.reviewedBy = actor;
      if (nextStatus === "actioned") report.resolutionAction = input.resolutionAction;
      if (input.internalReviewNote !== undefined) report.internalReviewNote = input.internalReviewNote.trim();
      if (input.reporterMessage !== undefined) report.reporterMessage = input.reporterMessage.trim();
      report.reviewHistory.push({ from: previousStatus, to: nextStatus, moderatorId: actor, occurredAt: report.reviewedAt });
      return sendJson(response, 200, { reportId: report.id, status: report.status,
        resolutionAction: report.resolutionAction, reviewedAt: report.reviewedAt,
        note: "Internal review notes are hidden from the reporter; only reporterMessage is returned in their status view." });
    }

    const accessAuditMatch = request.method === "GET"
      ? /^\/api\/creators\/([^/]+)\/access-audit$/.exec(url.pathname)
      : null;
    if (accessAuditMatch) {
      const actor = resolveActor(request);
      const creatorId = decodeURIComponent(accessAuditMatch[1]);
      if (actor !== creatorId) throw new HttpError(404, "Access audit not found.");
      const requestedLimit = Number(url.searchParams.get("limit") || 50);
      if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) throw new HttpError(400, "limit must be an integer from 1 to 100.");
      const rawCursor = url.searchParams.get("before");
      const cursor = rawCursor === null ? Number.POSITIVE_INFINITY : Number(rawCursor);
      if (!(cursor === Number.POSITIVE_INFINITY || (Number.isSafeInteger(cursor) && cursor > 0))) throw new HttpError(400, "before must be a positive audit cursor.");
      const matching = accessAudit.filter(event => event.creatorId === creatorId && event.sequence < cursor).sort((a, b) => b.sequence - a.sequence);
      const page = matching.slice(0, requestedLimit);
      const hasMore = matching.length > page.length;
      return sendJson(response, 200, {
        creatorId,
        events: page.map(({ sequence, ...event }) => event),
        nextCursor: hasMore && page.length ? page[page.length - 1].sequence : null,
        retainedEvents: accessAudit.filter(event => event.creatorId === creatorId).length,
        retentionLimit: MAX_AUDIT_EVENTS,
        note: "Local in-memory audit only. It resets on restart and is not a durable security log.",
      });
    }
    const catalogueMatch = request.method === "GET" ? /^\/api\/creators\/([^/]+)\/library\/catalogue$/.exec(url.pathname) : null;
    if (catalogueMatch) {
      const actor = resolveActor(request);
      const creatorId = decodeURIComponent(catalogueMatch[1]);
      auditContext.creatorId = creatorId;
      if (actor !== creatorId && getMembershipState(await accessRepository.getMembership(actor, creatorId)) !== "active") {
        throw new HttpError(403, "An active membership for this creator is required to view the catalogue.");
      }
      const creator = creatorProfiles.get(creatorId);
      if (!creator || !creator.libraryEnabled) throw new HttpError(404, "Creator library not found.");
      const items = [...creatorLibraryCatalogue.values()].filter(item => { const asset = assetById.get(item.assetId); return item.creatorId === creatorId && asset?.lifecycleState === "published" && !asset.removedAt; }).map(item => ({
        assetId: item.assetId, title: item.title, description: item.description,
        durationSeconds: item.durationSeconds, publishedAt: item.publishedAt,
        downloadsEnabled: Boolean(assetById.get(item.assetId)?.downloadsEnabled),
        thumbnailUrl: "/media/library/" + item.assetId + "/thumbnail",
        playbackSessionPath: "/api/creators/" + creatorId + "/library/" + item.assetId + "/playback-sessions",
      }));
      recordAccessAudit(auditContext, request, "allow", 200, "catalogue_access_granted");
      return sendJson(response, 200, { creatorId, items });
    }

    const downloadPermissionMatch = request.method === "POST"
      ? /^\/api\/assets\/([^/]+)\/download-permission$/.exec(url.pathname)
      : null;
    if (downloadPermissionMatch) {
      const actor = resolveActor(request);
      const assetId = decodeURIComponent(downloadPermissionMatch[1]);
      auditContext.assetId = assetId;
      const asset = assetById.get(assetId);
      auditContext.creatorId = asset?.ownerId || actor;
      if (!asset || asset.ownerId !== actor || asset.product !== "creator_library") throw new HttpError(404, "Creator Library asset not found.");
      if (asset.lifecycleState === "removed") throw new HttpError(409, "Removed media cannot change download permissions.");
      const input = await readJson(request);
      if (!input || typeof input.enabled !== "boolean") throw new HttpError(400, "enabled must be a boolean.");
      asset.downloadsEnabled = input.enabled;
      recordAccessAudit(auditContext, request, "allow", 200, "download_permission_updated");
      if (!input.enabled) revokeDownloadGrants({ assetId });
      return sendJson(response, 200, { assetId, downloadsEnabled: asset.downloadsEnabled, updatedBy: actor, updatedAt: new Date().toISOString() });
    }

    const createDownloadGrantMatch = request.method === "POST"
      ? /^\/api\/creators\/([^/]+)\/library\/([^/]+)\/downloads$/.exec(url.pathname)
      : null;
    if (createDownloadGrantMatch) {
      const actor = resolveActor(request);
      const creatorId = decodeURIComponent(createDownloadGrantMatch[1]);
      const assetId = decodeURIComponent(createDownloadGrantMatch[2]);
      auditContext.creatorId = creatorId;
      auditContext.assetId = assetId;
      const asset = assetById.get(assetId);
      const item = creatorLibraryCatalogue.get(assetId);
      if (!asset || !item || item.creatorId !== creatorId || asset.ownerId !== creatorId || asset.product !== "creator_library") {
        throw new HttpError(404, "Creator Library video not found.");
      }
      refreshAssetLifecycle(asset);
      ensureAssetNotPublished(asset);
      await authorizeCreatorLibraryFromRepository({ actor, asset, operation: "download", now: FIXED_NOW });
      const grant = createDownloadGrant({ actor, creatorId, assetId });
      recordAccessAudit(auditContext, request, "allow", 201, "download_authorization_issued");
      return sendJson(response, 201, {
        downloadId: grant.id, assetId, creatorId,
        downloadPath: "/media/library/" + assetId + "/downloads/" + grant.id,
        expiresAt: grant.expiresAt.toISOString(), expiresInSeconds: 300,
        purpose: "download_only",
        note: "Short-lived viewer- and asset-bound download authorization; every request rechecks current membership and the creator per-video download setting.",
      });
    }
    const createPlaybackSessionMatch = request.method === "POST"
      ? /^\/api\/creators\/([^/]+)\/library\/([^/]+)\/playback-sessions$/.exec(url.pathname)
      : null;
    if (createPlaybackSessionMatch) {
      const actor = resolveActor(request);
      const creatorId = decodeURIComponent(createPlaybackSessionMatch[1]);
      const assetId = decodeURIComponent(createPlaybackSessionMatch[2]);
      auditContext.creatorId = creatorId;
      auditContext.assetId = assetId;
      const asset = assetById.get(assetId);
      const catalogueItem = creatorLibraryCatalogue.get(assetId);
      if (!asset || !catalogueItem || catalogueItem.creatorId !== creatorId ||
          asset.ownerId !== creatorId || asset.product !== "creator_library") {
        throw new HttpError(404, "Creator library video not found.");
      }
      refreshAssetLifecycle(asset);
      ensureAssetNotPublished(asset);
      await authorizeCreatorLibraryFromRepository({ actor, asset, operation: "playback", now: FIXED_NOW });
      const { session, cookie: playbackCookie } = await createPlaybackSession({ actor, creatorId, assetId });
      recordAccessAudit(auditContext, request, "allow", 201, "playback_session_created");
      return sendJson(response, 201, {
        sessionId: session.id, assetId, creatorId,
        playbackPath: "/media/library/" + assetId + "/sessions/" + session.id,
        idleExpiresAt: session.expiresAt,
        absoluteExpiresAt: session.absoluteExpiresAt,
        idleTtlSeconds: Math.max(0, Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000)),
        absoluteTtlSeconds: Math.max(0, Math.floor((new Date(session.absoluteExpiresAt).getTime() - Date.now()) / 1000)),
        purpose: "playback_only",
        browserAuth: "HttpOnly path-scoped cookie",
        note: "The browser sends the HttpOnly cookie automatically for native media GET, HEAD and Range requests. The raw token is never returned in JSON.",
      }, { "Set-Cookie": playbackCookie.header });
    }

    const renewPlaybackMatch = request.method === "POST"
      ? /^\/api\/playback-sessions\/([^/]+)\/renew$/.exec(url.pathname)
      : null;
    if (renewPlaybackMatch) {
      const sessionId = decodeURIComponent(renewPlaybackMatch[1]);
      const knownSession = await accessRepository.getPlaybackSession(sessionId);
      if (knownSession) {
        auditContext.creatorId = knownSession.creatorId;
        auditContext.assetId = knownSession.assetId;
      }
      const actor = resolveActor(request);
      const current = await getActivePlaybackSession(sessionId, actor);
      auditContext.creatorId = current.creatorId;
      auditContext.assetId = current.assetId;
      const asset = assetById.get(current.assetId);
      if (!asset || asset.ownerId !== current.creatorId || asset.product !== "creator_library") {
        await accessRepository.revokePlaybackSession({ sessionId, actorId: actor, now: new Date().toISOString() });
        throw new HttpError(404, "Creator Library video not found.");
      }
      refreshAssetLifecycle(asset);
      ensureAssetNotPublished(asset);
      await authorizeCreatorLibraryFromRepository({ actor, asset, operation: "playback", now: FIXED_NOW });
      const next = buildPlaybackSession({ actor, creatorId: current.creatorId, assetId: current.assetId, absoluteExpiresAt: current.absoluteExpiresAt });
      const nextCookie = issuePlaybackCookie(next);
      const rotation = await accessRepository.rotatePlaybackSession({ previousSessionId: sessionId, actorId: actor, replacement: next, now: new Date().toISOString() });
      if (!rotation) throw new HttpError(409, "Playback session was already renewed, expired or revoked.");
      recordAccessAudit(auditContext, request, "allow", 200, "playback_session_renewed");
      return sendJson(response, 200, {
        sessionId: next.id, assetId: next.assetId, creatorId: next.creatorId,
        playbackPath: "/media/library/" + next.assetId + "/sessions/" + next.id,
        idleExpiresAt: next.expiresAt, absoluteExpiresAt: next.absoluteExpiresAt,
        idleTtlSeconds: Math.max(0, Math.floor((new Date(next.expiresAt).getTime() - Date.now()) / 1000)),
        absoluteTtlSeconds: Math.max(0, Math.floor((new Date(next.absoluteExpiresAt).getTime() - Date.now()) / 1000)),
        previousSessionInvalidated: true,
        browserAuth: "rotated HttpOnly path-scoped cookie",
      }, { "Set-Cookie": [clearPlaybackCookie(current), nextCookie.header] });
    }

    const revokePlaybackMatch = request.method === "DELETE"
      ? /^\/api\/playback-sessions\/([^/]+)$/.exec(url.pathname)
      : null;
    if (revokePlaybackMatch) {
      const sessionId = decodeURIComponent(revokePlaybackMatch[1]);
      const knownSession = await accessRepository.getPlaybackSession(sessionId);
      if (knownSession) {
        auditContext.creatorId = knownSession.creatorId;
        auditContext.assetId = knownSession.assetId;
      }
      const actor = resolveActor(request);
      const session = await accessRepository.revokePlaybackSession({ sessionId, actorId: actor, now: new Date().toISOString() });
      if (!session) throw new HttpError(404, "Playback session not found.");
      recordAccessAudit(auditContext, request, "allow", 200, "playback_session_revoked");
      return sendJson(response, 200, { sessionId, state: session.state, revokedAt: session.revokedAt || null },
        { "Set-Cookie": clearPlaybackCookie(session) });
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/creators/") && url.pathname.endsWith("/membership")) {
      const match = /^\/api\/creators\/([^/]+)\/membership$/.exec(url.pathname);
      if (match) {
        const actor = resolveActor(request);
        const creatorId = decodeURIComponent(match[1]);
        const membership = await accessRepository.getMembership(actor, creatorId);
        if (!membership) throw new HttpError(404, "Membership not found.");
        return sendJson(response, 200, {
          creatorId,
          memberId: actor,
          status: getMembershipState(membership),
          startedAt: membership.startedAt,
          expiresAt: membership.expiresAt,
          suspendedAt: membership.suspendedAt,
          revokedAt: membership.revokedAt,
        });
      }
    }

      const membershipRoute = /^\/api\/creators\/([^/]+)\/memberships\/([^/]+)\/(suspend|reinstate)$/.exec(url.pathname);
      if (request.method === "POST" && membershipRoute) {
        const actor = resolveActor(request);
        const [, creatorId, memberId, action] = membershipRoute.map((part) => decodeURIComponent(part));
        if (actor !== creatorId) throw new HttpError(404, "Creator membership not found.");
        if (!identities.has(memberId) || memberId === creatorId) throw new HttpError(404, "Member not found.");
        const membership = await accessRepository.getMembership(memberId, creatorId);
        if (!membership) throw new HttpError(404, "Membership not found.");
        if (getMembershipState(membership) === "expired" || membership.status === "revoked") {
          throw new HttpError(409, "Expired or revoked membership cannot be reinstated.");
        }
        const updated = await accessRepository.transitionMembership({
          memberId, creatorId, status: action === "suspend" ? "suspended" : "active",
          now: new Date(FIXED_NOW).toISOString(),
        });
        if (action === "suspend") revokeDownloadGrants({ actorId: memberId, creatorId });
        return sendJson(response, 200, {
          creatorId,
          memberId,
          status: getMembershipState(updated),
          expiresAt: updated.expiresAt,
          suspendedAt: updated.suspendedAt,
        });
      }

      const revokeMembershipRoute = /^\/api\/creators\/([^/]+)\/memberships\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && revokeMembershipRoute) {
        const actor = resolveActor(request);
        const [, creatorId, memberId] = revokeMembershipRoute.map((part) => decodeURIComponent(part));
        if (actor !== creatorId) throw new HttpError(404, "Creator membership not found.");
        const membership = await accessRepository.getMembership(memberId, creatorId);
        if (!membership) throw new HttpError(404, "Membership not found.");
        const updated = await accessRepository.transitionMembership({
          memberId, creatorId, status: "revoked", now: new Date(FIXED_NOW).toISOString(),
        });
        revokeDownloadGrants({ actorId: memberId, creatorId });
        return sendJson(response, 200, {
          creatorId, memberId, status: "revoked", revokedAt: updated.revokedAt,
        });
      }

    if (request.method === "POST") {
      const validateAssetId = matchPath(url.pathname, /^\/api\/assets\/([^/]+)\/validate$/);
      if (validateAssetId) {
        const actor = resolveActor(request);
        const asset = await getOwnedAsset(request, validateAssetId);
        if (!asset || asset.ownerId !== actor) throw new HttpError(404, "Asset not found.");
        if (asset.lifecycleState === "published") throw new HttpError(409, "Published media cannot be revalidated.");
        if (asset.lifecycleState === "rejected") throw new HttpError(409, "Rejected media cannot be validated.");
        if (asset.lifecycleState === "validation_passed") {
          return sendJson(response, 200, { assetId: asset.id, lifecycleState: asset.lifecycleState, validation: asset.validation });
        }
        if (asset.lifecycleState !== "awaiting_validation") throw new HttpError(409, "Asset is not awaiting validation.");
        if (asset.product === "view_once") {
          throw new HttpError(409, "View Once clips require worker processing and a separate approval gate before validation or publication.");
        }

        const metadata = await storage.getMetadata(asset.objectKey);
        const failures = [];
        if (!metadata) failures.push("storage_object_missing");
        if (!Number.isSafeInteger(asset.byteSize) || asset.byteSize < 1 || asset.byteSize > MAX_VIEW_ONCE_UPLOAD_BYTES) failures.push("byte_size_out_of_bounds");
        if (metadata && metadata.size !== asset.byteSize) failures.push("stored_size_mismatch");
        if (asset.product === "view_once" && metadata?.contentType &&
            metadata.contentType !== asset.contentType) failures.push("stored_content_type_mismatch");
        const viewOnceDurationMs = asset.durationMs || asset.durationSeconds * 1000;
        if ((asset.product === "view_once" &&
              (!Number.isInteger(viewOnceDurationMs) || viewOnceDurationMs < 1 || viewOnceDurationMs > 10_000)) ||
            (asset.product === "creator_library" &&
              (!Number.isInteger(asset.durationSeconds) || asset.durationSeconds < 1 || asset.durationSeconds > 3600))) {
          failures.push("duration_out_of_bounds");
        }
        if (asset.product === "view_once" && asset.contentType !== "video/mp4") {
          failures.push("unsupported_video_content_type");
        }
        if (metadata && metadata.size > 0 &&
            sha256(await storage.readRange(asset.objectKey, 0, metadata.size - 1)) !== asset.sha256) {
          failures.push("stored_checksum_mismatch");
        }
        if (asset.product === "view_once" && metadata) {
          if (metadata.size < 12) failures.push("invalid_mp4_container");
          else {
            const header = await storage.readRange(asset.objectKey, 0, 11);
            if (header.length !== 12 || header.subarray(4, 8).toString("ascii") !== "ftyp") failures.push("invalid_mp4_container");
          }
        }
        asset.validation = {
          checkedAt: new Date().toISOString(),
          checks: ["storage_object_exists", "byte_size_matches", "sha256_matches", "declared_duration_within_mock_bounds"],
          failures,
          mediaProbePerformed: false,
        };
        if (failures.length) {
          asset.lifecycleState = "rejected";
          if (asset.product === "view_once") {
            const uploadSession = await viewOnceRepository.getUploadSessionByAssetId({
              assetId: asset.id, ownerId: actor,
            });
            if (uploadSession?.state === "finalized") {
              await viewOnceRepository.transitionUploadSession({
                sessionId: uploadSession.id, ownerId: actor, fromState: "finalized", toState: "rejected",
                now: viewOnceNow().toISOString(),
              });
            }
          }
          return sendJson(response, 422, { assetId: asset.id, lifecycleState: asset.lifecycleState, validation: asset.validation });
        }
        if (asset.product === "view_once") {
          const uploadSession = await viewOnceRepository.getUploadSessionByAssetId({
            assetId: asset.id, ownerId: actor,
          });
          if (!uploadSession || uploadSession.state !== "finalized") {
            throw new HttpError(409, "Durable View Once upload session is not ready for validation.");
          }
          const validated = await viewOnceRepository.transitionUploadSession({
            sessionId: uploadSession.id, ownerId: actor,
            fromState: "finalized", toState: "validated",
            now: viewOnceNow().toISOString(),
          });
          if (!validated) throw new HttpError(409, "View Once upload validation state changed concurrently.");
        }
        asset.lifecycleState = "validation_passed";
        if (asset.product === "creator_library") {
          asset.moderationStatus = "pending_review";
          asset.moderationSubmittedAt = new Date().toISOString();
          asset.moderationReviewedAt = null;
          asset.moderationReviewedBy = null;
          asset.moderationDecisionNote = null;
        }
        return sendJson(response, 200, {
          assetId: asset.id, lifecycleState: asset.lifecycleState,
          moderationStatus: asset.moderationStatus || "not_required",
          validation: asset.validation,
          note: asset.product === "creator_library"
            ? "Integrity validation passed. A separate moderator approval is required before Creator Library publication."
            : "Integrity validation passed."
        });
      }

      const publishAssetId = matchPath(url.pathname, /^\/api\/assets\/([^/]+)\/publish$/);
      if (publishAssetId) {
        const actor = resolveActor(request);
        const asset = await getOwnedAsset(request, publishAssetId);
        if (!asset || asset.ownerId !== actor) throw new HttpError(404, "Asset not found.");
        if (asset.lifecycleState === "published") {
          return sendJson(response, 200, { assetId: asset.id, lifecycleState: asset.lifecycleState, publishedAt: asset.publishedAt, expiresAt: asset.expiresAt });
        }
        if (asset.lifecycleState !== "validation_passed") throw new HttpError(409, "Asset must pass validation before publishing.");
        if (asset.product === "creator_library" && asset.moderationStatus !== "approved") {
          throw new HttpError(409, "Creator Library media requires moderator approval before publication.");
        }
        if (asset.product === "view_once" &&
            (!asset.rightsAttested || asset.moderationStatus !== "approved")) {
          throw new HttpError(409, "View Once media requires owner rights attestation and independent moderator approval before publication.");
        }
        if (!await storage.getMetadata(asset.objectKey)) throw new HttpError(409, "Validated storage object is no longer available.");

        const publishedAt = new Date(viewOnceNow());
        const expiresAt = asset.product === "view_once"
          ? new Date(publishedAt.getTime() + 12 * 60 * 60 * 1000)
          : null;
        if (asset.product === "view_once") {
          const uploadSession = await viewOnceRepository.getUploadSessionByAssetId({
            assetId: asset.id, ownerId: actor,
          });
          if (!uploadSession || uploadSession.state !== "validated") {
            throw new HttpError(409, "View Once media must have a durably validated upload session before publication.");
          }
          let publishedClip;
          try {
            publishedClip = await viewOnceRepository.publishUploadSession({
              sessionId: uploadSession.id, ownerId: actor, now: publishedAt.toISOString(),
            });
          } catch (error) {
            if (/at most six unexpired clips/i.test(error.message)) {
              throw new HttpError(409, "A View Once status can contain at most six unexpired clips.");
            }
            throw error;
          }
          if (!publishedClip) {
            const existing = await viewOnceRepository.getClip(asset.id);
            if (!existing || existing.ownerId !== actor) throw new HttpError(409, "View Once status is unavailable or publication was already claimed.");
            asset.publishedAt = new Date(existing.publishedAt);
            asset.expiresAt = new Date(existing.expiresAt);
            asset.lifecycleState = "published";
            return sendJson(response, 200, {
              assetId: asset.id, lifecycleState: asset.lifecycleState,
              publishedAt: asset.publishedAt, expiresAt: asset.expiresAt,
              viewOnceExpiryHours: 12,
            });
          }
          asset.publishedAt = new Date(publishedClip.publishedAt);
          asset.expiresAt = new Date(publishedClip.expiresAt);
          asset.lifecycleState = "published";
          return sendJson(response, 200, {
            assetId: asset.id, lifecycleState: asset.lifecycleState,
            publishedAt: asset.publishedAt, expiresAt: asset.expiresAt,
            viewOnceExpiryHours: 12,
          });
        }
        asset.publishedAt = publishedAt;
        asset.expiresAt = expiresAt;
        asset.lifecycleState = "published";
        return sendJson(response, 200, {
          assetId: asset.id,
          lifecycleState: asset.lifecycleState,
          publishedAt: asset.publishedAt,
          expiresAt: asset.expiresAt,
          viewOnceExpiryHours: asset.product === "view_once" ? 12 : null,
        });
      }

      const finalizeId = matchPath(url.pathname, /^\/api\/uploads\/([^/]+)\/finalize$/);
      if (finalizeId) {
        let session = await getOwnedUploadSession(request, finalizeId);
        let reclaimedFinalization = false;
        if (session.state === "finalizing") {
          const reclaimed = await viewOnceRepository.reclaimStaleFinalizingUploadSession({
            sessionId: session.id, ownerId: session.ownerId,
            now: viewOnceNow().toISOString(), staleAfterMs: 5 * 60 * 1000,
          });
          if (!reclaimed) throw new HttpError(409, "Another request is still finalizing this upload.");
          session = reclaimed;
          reclaimedFinalization = true;
        }
        if (["finalized", "validated", "published"].includes(session.state)) {
          const lifecycleState = session.state === "published" ? "published"
            : session.state === "validated" ? "validation_passed" : "awaiting_validation";
          return sendJson(response, 200, {
            sessionId: session.id, state: session.state,
            assetId: session.assetId, lifecycleState,
            processingQueued: session.product === "view_once",
          });
        }

        if (session.product === "view_once") {
          if (!["uploaded", "finalizing"].includes(session.state)) {
            throw new HttpError(409, "Upload bytes must be received before finalization.");
          }
          if (session.uploadedSize !== session.expectedSize) throw new HttpError(400, "Uploaded byte count mismatch.");
          const stagingKey = session.stagingObjectKey || session.stagingKey;
          if (session.actualSha256 !== session.expectedSha256) {
            await viewOnceRepository.transitionUploadSession({
              sessionId: session.id, ownerId: session.ownerId,
              fromState: session.state, toState: "rejected", now: viewOnceNow().toISOString(),
            });
            await Promise.resolve(storage.deleteStagingObject(stagingKey)).catch(() => {});
            throw new HttpError(422, "SHA-256 checksum mismatch; staged data was discarded.");
          }

          if (session.state === "uploaded") {
            const finalizing = await viewOnceRepository.transitionUploadSession({
              sessionId: session.id, ownerId: session.ownerId,
              fromState: "uploaded", toState: "finalizing", now: viewOnceNow().toISOString(),
            });
            if (!finalizing) throw new HttpError(409, "Another request is already finalizing this upload.");
            session = finalizing;
          } else if (!reclaimedFinalization) {
            throw new HttpError(409, "Another request is still finalizing this upload.");
          }

          const assetId = session.assetId;
          const finalKey = "private/view-once/" + assetId;
          const coverStagingKey = session.coverStagingObjectKey || session.coverStagingKey;
          const coverFinalKey = coverStagingKey ? "private/view-once-covers/" + assetId + ".jpg" : null;
          let promoted = null;
          let coverPromoted = null;
          let finalizedPersisted = false;
          try {
            const existingFinal = await storage.getMetadata(finalKey);
            if (existingFinal) {
              if (existingFinal.size !== session.expectedSize) {
                throw new HttpError(422, "Existing promoted video has an unexpected size.");
              }
              const existingBytes = await storage.readRange(finalKey, 0, existingFinal.size - 1);
              if (sha256(existingBytes) !== session.actualSha256) {
                throw new HttpError(422, "Existing promoted video failed its SHA-256 check.");
              }
              promoted = existingFinal;
            } else {
              promoted = await storage.promoteStagingObject(stagingKey, finalKey, session.expectedSize);
            }

            if (coverStagingKey) {
              const existingCover = await storage.getMetadata(coverFinalKey);
              if (existingCover) {
                if (!Number.isSafeInteger(existingCover.size) || existingCover.size < 3 ||
                    existingCover.size > MAX_COVER_BYTES) {
                  throw new HttpError(422, "Existing promoted cover frame has an invalid size.");
                }
                const signature = await storage.readRange(coverFinalKey, 0, 2);
                if (signature.length !== 3 || signature[0] !== 0xff ||
                    signature[1] !== 0xd8 || signature[2] !== 0xff) {
                  throw new HttpError(422, "Existing promoted cover frame is not a JPEG.");
                }
                coverPromoted = existingCover;
              } else {
                const coverMetadata = await storage.getStagingMetadata(coverStagingKey);
                if (!coverMetadata || !Number.isSafeInteger(coverMetadata.size) ||
                    coverMetadata.size < 3 || coverMetadata.size > MAX_COVER_BYTES) {
                  throw new HttpError(422, "Stored cover frame failed its size check.");
                }
                coverPromoted = await storage.promoteStagingObject(
                  coverStagingKey, coverFinalKey, coverMetadata.size,
                );
              }
            }

            const finalizedAt = viewOnceNow().toISOString();
            const finalized = await viewOnceRepository.finalizeUploadSessionAndEnqueueJob({
              sessionId: session.id, ownerId: session.ownerId,
              patch: { finalObjectKey: finalKey, coverObjectKey: coverFinalKey, finalizedAt },
              now: finalizedAt,
            });
            if (!finalized) throw new HttpError(409, "Upload session changed during object promotion.");
            finalizedPersisted = true;
            await Promise.resolve(storage.deleteStagingObject(stagingKey)).catch(() => {});
            if (coverStagingKey) await Promise.resolve(storage.deleteStagingObject(coverStagingKey)).catch(() => {});

            const asset = {
              id: assetId, objectKey: finalKey, coverObjectKey: coverFinalKey,
              product: "view_once", ownerId: session.ownerId, statusId: session.statusId,
              publishedAt: null, expiresAt: null, removedAt: null, downloadsEnabled: false,
              durationMs: session.durationMs, durationSeconds: session.durationMs / 1000,
              byteSize: promoted.size, sha256: session.actualSha256,
              contentType: session.contentType, lifecycleState: "awaiting_validation",
              rightsAttested: false,
              moderationStatus: "pending_review",
            };
            assets.push(asset);
            assetById.set(assetId, asset);
            return sendJson(response, 201, {
              sessionId: session.id, state: "finalized", assetId,
              lifecycleState: asset.lifecycleState, byteSize: asset.byteSize,
              processingQueued: true,
              coverSelected: Boolean(coverPromoted),
              note: "Byte integrity verified. Media probing and transcoding remain separate worker responsibilities.",
            });
          } catch (error) {
            if (!finalizedPersisted) {
              const currentSession = await viewOnceRepository.getUploadSession({
                sessionId: session.id, ownerId: session.ownerId,
              }).catch(() => null);
              const stillOwnsLease = currentSession?.state === "finalizing" &&
                currentSession.updatedAt === session.updatedAt;
              if (stillOwnsLease && error.status === 422) {
                await Promise.resolve(storage.deleteStagingObject(stagingKey)).catch(() => {});
                if (coverStagingKey) await Promise.resolve(storage.deleteStagingObject(coverStagingKey)).catch(() => {});
                await Promise.resolve(storage.deleteStagingObject(finalKey)).catch(() => {});
                if (coverFinalKey) await Promise.resolve(storage.deleteStagingObject(coverFinalKey)).catch(() => {});
                await viewOnceRepository.transitionUploadSession({
                  sessionId: session.id, ownerId: session.ownerId,
                  fromState: "finalizing", toState: "rejected",
                  now: viewOnceNow().toISOString(),
                }).catch(() => {});
              }
            }
            throw error;
          }
        }

        if (session.state !== "uploaded") throw new HttpError(409, "Upload bytes must be received before finalization.");
        if (session.uploadedSize !== session.expectedSize) throw new HttpError(400, "Uploaded byte count mismatch.");
        if (session.actualSha256 !== session.expectedSha256) {
          await Promise.resolve(storage.deleteStagingObject(session.stagingKey)).catch(() => {});
          session.state = "rejected";
          throw new HttpError(422, "SHA-256 checksum mismatch; staged bytes were discarded.");
        }

        const assetId = randomUUID();
        const finalKey = "private/" + session.product + "/" + randomUUID();
        const promoted = storage.promoteStagingObject(session.stagingKey, finalKey, session.expectedSize);
        const asset = {
          id: assetId,
          objectKey: finalKey,
          product: session.product,
          ownerId: session.ownerId,
          publishedAt: null,
          expiresAt: null,
          removedAt: null,
          downloadsEnabled: false,
          durationSeconds: session.durationSeconds,
          byteSize: promoted.size,
          sha256: session.actualSha256,
          contentType: "application/octet-stream",
          lifecycleState: "awaiting_validation",
          moderationStatus: session.product === "creator_library" ? "not_submitted" : "not_required",
          moderationSubmittedAt: null,
          moderationReviewedAt: null,
          moderationReviewedBy: null,
          moderationDecisionNote: null,
        };
        assets.push(asset);
        assetById.set(assetId, asset);
        session.state = "finalized";
        session.assetId = assetId;
        return sendJson(response, 201, {
          sessionId: session.id,
          state: session.state,
          assetId,
          lifecycleState: asset.lifecycleState,
          processingQueued: false,
          byteSize: asset.byteSize,
          sha256: asset.sha256,
          note: "Byte integrity only. Media probing, transcoding, thumbnails, moderation and publishing are not performed.",
        });
      }

      const clipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/claim$/);
      if (clipId) {
        const actor = resolveActor(request);
        const asset = assetById.get(clipId) || await viewOnceRepository.getClip(clipId);
        if (asset) refreshAssetLifecycle(asset);
        const now = viewOnceNow();
        if (!asset || asset.product !== "view_once" || asset.lifecycleState !== "published" ||
            asset.removedAt || new Date(asset.publishedAt) > now || new Date(asset.expiresAt) <= now) {
          throw new HttpError(404, "Clip is unavailable.");
        }
        const leaseId = randomUUID();
        const cookieToken = randomBytes(32).toString("base64url");
        const claim = await viewOnceRepository.claimClip({
          viewerId: actor, clipId, leaseId, cookieTokenHash: hashPlaybackToken(cookieToken),
          now: viewOnceNow().toISOString(), leaseMs: 30_000,
        });
        if (!claim) {
          const previous = await viewOnceRepository.getClaim({ viewerId: actor, clipId });
          throw new HttpError(409, previous?.state === "completed"
            ? "This viewer has already completed this clip."
            : "This clip is already claimed on another device or is unavailable.");
        }
        return sendJson(response, 201, {
          claimId: claim.leaseId, state: claim.state, leaseExpiresAt: claim.leaseExpiresAt,
        }, { "Set-Cookie": issueViewOnceCookies(clipId, cookieToken, 30) });
      }

      const startClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/start$/);
      if (startClipId) {
        const actor = resolveActor(request);
        const cookieToken = readViewOnceCookie(request, VIEW_ONCE_API_COOKIE_NAME);
        if (!cookieToken) throw new HttpError(401, "A scoped View Once playback cookie is required.");
        const started = await viewOnceRepository.startPlaybackByCookie({
          clipId: startClipId, cookieTokenHash: hashPlaybackToken(cookieToken),
          now: viewOnceNow().toISOString(),
        });
        if (!started || started.viewerId !== actor) {
          throw new HttpError(403, "A current playback lease for this viewer is required.");
        }
        return sendJson(response, 200, {
          state: "playing", playbackStartedAt: started.playbackStartedAt,
        });
      }

      const replyClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/replies$/);
      if (replyClipId) {
        const actor = resolveActor(request);
        const body = await readJson(request);
        const reply = await viewOnceRepository.sendPrivateReply({
          clipId: replyClipId,
          senderId: actor,
          replyId: randomUUID(),
          text: body.text,
          now: viewOnceNow().toISOString(),
        });
        if (!reply) throw new HttpError(403, "A live or completed View Once claim is required to reply.");
        return sendJson(response, 201, { reply });
      }

      const completeClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/complete$/);
      if (completeClipId) {
        const actor = resolveActor(request);
        const cookieToken = readViewOnceCookie(request, VIEW_ONCE_API_COOKIE_NAME);
        if (!cookieToken) throw new HttpError(401, "A scoped View Once playback cookie is required.");
        const cookieTokenHash = hashPlaybackToken(cookieToken);
        const activeClaim = await viewOnceRepository.getActiveClaimByCookie({
          clipId: completeClipId, cookieTokenHash, now: viewOnceNow().toISOString(),
        });
        if (!activeClaim || activeClaim.viewerId !== actor) {
          throw new HttpError(403, "A current playback lease for this viewer is required.");
        }
        const completed = await viewOnceRepository.completeClipViewByCookie({
          clipId: completeClipId, cookieTokenHash, now: viewOnceNow().toISOString(),
        });
        if (!completed) {
          throw new HttpError(409, "Playback has not met the server-validated completion threshold.");
        }
        return sendJson(response, 200, {
          state: completed.state, completedAt: completed.completedAt,
          minimumElapsedPlaybackRatio: 0.9,
        }, { "Set-Cookie": clearViewOnceCookies(completeClipId) });
      }
    }

    if (request.method === "GET") {
      const repliesClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/replies$/);
      if (repliesClipId) {
        const actor = resolveActor(request);
        const clip = await viewOnceRepository.getClip(repliesClipId);
        if (!clip) throw new HttpError(404, "View Once clip not found.");
        const claim = await viewOnceRepository.getClaim({ viewerId: actor, clipId: repliesClipId });
        const now = viewOnceNow().getTime();
        const hasViewerAccess = claim && (
          claim.state === "completed" ||
          (["reserved", "active"].includes(claim.state) && Date.parse(claim.leaseExpiresAt) > now)
        );
        if (actor !== clip.ownerId && !hasViewerAccess) {
          throw new HttpError(403, "Only the clip owner and its viewer can read private replies.");
        }
        const replies = await viewOnceRepository.listPrivateReplies({ actorId: actor, clipId: repliesClipId });
        return sendJson(response, 200, { replies });
      }
    }

    if (request.method === "GET" && url.pathname === "/api/view-once/rail") {
      const actor = resolveActor(request);
      const rail = await viewOnceRepository.listRail({ viewerId: actor, now: viewOnceNow().toISOString() });
      return sendJson(response, 200, { statuses: rail });
    }

    if (request.method === "DELETE") {
      const releaseClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)\/claim$/);
      if (releaseClipId) {
        const actor = resolveActor(request);
        const leaseId = url.searchParams.get("leaseId");
        if (!leaseId) throw new HttpError(400, "leaseId is required.");
        const released = await viewOnceRepository.releaseInterruptedClaim({
          viewerId: actor, clipId: releaseClipId, leaseId, now: viewOnceNow().toISOString(),
        });
        return sendJson(response, released ? 200 : 409, { released }, {
          "Set-Cookie": clearViewOnceCookies(releaseClipId),
        });
      }

      const removeClipId = matchPath(url.pathname, /^\/api\/view-once\/([^/]+)$/);
      if (removeClipId) {
        const actor = resolveActor(request);
        const existing = await viewOnceRepository.getClip(removeClipId);
        if (!existing || existing.ownerId !== actor) throw new HttpError(404, "View Once clip not found.");
        if (existing.lifecycleState === "removed") {
          return sendJson(response, 200, {
            clipId: removeClipId, lifecycleState: "removed", removedAt: existing.removedAt || null,
          });
        }
        const now = viewOnceNow().toISOString();
        const removed = await viewOnceRepository.removeClip({
          ownerId: actor, clipId: removeClipId, now,
        });
        if (!removed) throw new HttpError(409, "View Once clip could not be removed.");
        const asset = assetById.get(removeClipId);
        if (asset) {
          asset.lifecycleState = "removed";
          asset.removedAt = new Date(now);
        }
        return sendJson(response, 200, {
          clipId: removeClipId,
          lifecycleState: "removed",
          removedAt: now,
          storageCleanup: "deferred",
        });
      }
    }

    const moderationDecisionMatch = request.method === "POST"
      ? /^\/api\/moderation\/view-once\/([^/]+)\/decision$/.exec(url.pathname)
      : null;
    if (moderationDecisionMatch) {
      const actor = resolveActor(request);
      if (typeof viewOnceRepository.decideModeration !== "function") {
        throw new HttpError(503, "Moderator decisions are unavailable in this storage mode.");
      }
      const sessionId = decodeURIComponent(moderationDecisionMatch[1]);
      const input = await readJson(request);
      if (!input || !["approved", "rejected"].includes(input.decision)) {
        throw new HttpError(400, "decision must be approved or rejected.");
      }
      if (input.note !== undefined &&
          (typeof input.note !== "string" || input.note.trim().length > 1000)) {
        throw new HttpError(400, "note must be a string of at most 1,000 characters.");
      }
      try {
        const decision = await viewOnceRepository.decideModeration({
          moderatorId: actor,
          sessionId,
          decision: input.decision,
          note: input.note?.trim() || null,
        });
        if (!decision) throw new HttpError(409, "Submission is no longer eligible for moderation.");
        return sendJson(response, 200, {
          sessionId: decision.sessionId,
          moderationStatus: decision.moderationStatus,
          reviewedAt: decision.reviewedAt,
          reviewedBy: decision.reviewedBy,
          decisionNote: decision.decisionNote,
        }, { "Cache-Control": "private, no-store, max-age=0" });
      } catch (error) {
        if (error?.code === "42501") {
          throw new HttpError(409, "Submission is unavailable or the required recent preview is missing.");
        }
        throw error;
      }
    }

    if (request.method === "GET") {
      const moderationPreviewMatch = /^\/api\/moderation\/view-once\/([^/]+)\/media$/.exec(url.pathname);
      if (moderationPreviewMatch) {
        const actor = resolveActor(request);
        if (!moderationPreviewStorage || typeof viewOnceRepository.getModerationMedia !== "function") {
          throw new HttpError(503, "Private moderator preview is not configured.");
        }
        const sessionId = decodeURIComponent(moderationPreviewMatch[1]);
        let media;
        try {
          media = await viewOnceRepository.getModerationMedia({ moderatorId: actor, sessionId });
        } catch (error) {
          if (error?.code === "42501") throw new HttpError(403, "Active moderator access is required.");
          throw error;
        }
        if (!media || !media.objectKey?.startsWith("private/view-once-processed/") ||
            media.contentType !== "video/mp4" || !Number.isSafeInteger(media.byteSize) ||
            media.byteSize < 1 || media.byteSize > MAX_VIEW_ONCE_UPLOAD_BYTES ||
            !Number.isInteger(media.durationMs) || media.durationMs < 1 || media.durationMs > 10000) {
          throw new HttpError(404, "Pending moderator media was not found.");
        }
        let preview;
        try {
          preview = await moderationPreviewStorage.openRead(media.objectKey, {
            range: request.headers.range,
          });
        } catch (error) {
          if (error?.code === "moderation_preview_range_invalid") throw new HttpError(400, "A single valid byte range is required.");
          if (error?.code === "storage_http_416") throw new HttpError(416, "Requested media range is not satisfiable.");
          throw error;
        }
        const returnedLength = preview.contentLength && /^\d+$/.test(preview.contentLength)
          ? Number(preview.contentLength)
          : null;
        if (preview.status === 206) {
          const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(preview.contentRange || "");
          if (!match || returnedLength === null ||
              Number(match[3]) !== media.byteSize ||
              Number(match[2]) < Number(match[1]) ||
              returnedLength !== Number(match[2]) - Number(match[1]) + 1) {
            preview.body.destroy();
            throw new HttpError(502, "Private media range response failed integrity checks.");
          }
        } else if (returnedLength !== null && returnedLength !== media.byteSize) {
          preview.body.destroy();
          throw new HttpError(502, "Private media size does not match its approved metadata.");
        }
        const headers = {
          "Content-Type": "video/mp4",
          "Accept-Ranges": preview.acceptRanges || "bytes",
          "Cache-Control": "private, no-store, max-age=0",
          "Content-Disposition": "inline; filename=moderation-preview.mp4",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        };
        if (returnedLength !== null) headers["Content-Length"] = String(returnedLength);
        if (preview.status === 206 && preview.contentRange) headers["Content-Range"] = preview.contentRange;
        response.writeHead(preview.status, headers);
        preview.body.on("error", () => response.destroy());
        preview.body.on("end", async () => {
          try {
            if (typeof viewOnceRepository.recordModerationPreview !== "function") {
              response.destroy();
              return;
            }
            if (!request.headers.range && preview.status === 200) {
              await viewOnceRepository.recordModerationPreview({ moderatorId: actor, sessionId });
            }
            response.end();
          } catch {
            response.destroy();
          }
        });
        preview.body.pipe(response, { end: false });
        return;
      }

      if (url.pathname === "/api/moderation/view-once/queue") {
        if (typeof viewOnceRepository.listModerationQueue !== "function") {
          throw new HttpError(503, "Moderator review is unavailable in this storage mode.");
        }
        const rawLimit = url.searchParams.get("limit");
        const limit = rawLimit === null ? 30 : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new HttpError(400, "Queue limit must be a whole number from 1 to 100.");
        }
        try {
          const items = await viewOnceRepository.listModerationQueue({
            moderatorId: resolveActor(request), limit,
          });
          return sendJson(response, 200, {
            items: items.map(item => ({
              sessionId: item.sessionId,
              assetId: item.assetId,
              ownerId: item.ownerId,
              submittedAt: item.submittedAt,
              durationMs: item.durationMs,
              processedSize: item.processedSize,
              posterSize: item.posterSize,
            })),
          }, { "Cache-Control": "private, no-store, max-age=0" });
        } catch (error) {
          if (error?.code === "42501") throw new HttpError(403, "Active moderator access is required.");
          throw error;
        }
      }

      const assetStatusId = matchPath(url.pathname, /^\/api\/assets\/([^/]+)$/);
      if (assetStatusId) {
        const asset = await getOwnedAsset(request, assetStatusId);
        if (!asset) throw new HttpError(404, "Asset not found.");
        refreshAssetLifecycle(asset);
        return sendJson(response, 200, {
          assetId: asset.id,
          product: asset.product,
          lifecycleState: asset.lifecycleState,
          publishedAt: asset.publishedAt,
          expiresAt: asset.expiresAt,
          removedAt: asset.removedAt,
          ...(asset.product === "view_once" ? {
            rightsAttested: Boolean(asset.rightsAttested),
            moderationStatus: asset.moderationStatus || "pending_review",
          } : {}),
        });
      }
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const viewOnceId = matchPath(url.pathname, /^\/media\/view-once\/([^/]+)$/);
      if (viewOnceId) {
        const asset = assetById.get(viewOnceId) || await viewOnceRepository.getClip(viewOnceId);
        if (!asset) throw new HttpError(404, "Media not found.");
        refreshAssetLifecycle(asset);
        ensureAssetNotPublished(asset);
        const cookieToken = readViewOnceCookie(request, VIEW_ONCE_MEDIA_COOKIE_NAME);
        if (!cookieToken) throw new HttpError(401, "A scoped View Once playback cookie is required.");
        const activeClaim = await viewOnceRepository.getActiveClaimByCookie({
          clipId: asset.id, cookieTokenHash: hashPlaybackToken(cookieToken),
          now: viewOnceNow().toISOString(),
        });
        if (!activeClaim) throw new HttpError(403, "A live, viewer-specific playback lease is required.");
        return await sendMedia(request, response, asset, { storage });
      }


      const thumbnailMatch = /^\/media\/library\/([^/]+)\/thumbnail$/.exec(url.pathname);
      if (thumbnailMatch) {
        const actor = resolveActor(request);
        const assetId = decodeURIComponent(thumbnailMatch[1]);
        auditContext.assetId = assetId;
        const asset = assetById.get(assetId);
        const item = creatorLibraryCatalogue.get(assetId);
        if (!asset || !item || asset.product !== "creator_library") throw new HttpError(404, "Media not found.");
        ensureAssetNotPublished(asset);
        auditContext.creatorId = asset.ownerId;
        await authorizeCreatorLibraryFromRepository({ actor, asset, operation: "playback", now: FIXED_NOW });
        await sendMedia(request, response, { ...asset, id: asset.id + "-thumbnail", objectKey: item.thumbnailObjectKey, contentType: "application/octet-stream" }, { storage });
        recordAccessAudit(auditContext, request, "allow", request.headers.range ? 206 : 200, "thumbnail_access_granted");
        return;
      }

      const downloadMediaMatch = /^\/media\/library\/([^/]+)\/downloads\/([^/]+)$/.exec(url.pathname);
      if (downloadMediaMatch) {
        const actor = resolveActor(request);
        const assetId = decodeURIComponent(downloadMediaMatch[1]);
        const downloadId = decodeURIComponent(downloadMediaMatch[2]);
        auditContext.assetId = assetId;
        const asset = assetById.get(assetId);
        if (!asset || asset.product !== "creator_library") throw new HttpError(404, "Media not found.");
        const grant = getActiveDownloadGrant(downloadId, actor);
        if (grant.assetId !== assetId || grant.purpose !== "download") throw new HttpError(403, "Download authorization is not bound to this video.");
        refreshAssetLifecycle(asset);
        ensureAssetNotPublished(asset);
        if (asset.ownerId !== grant.creatorId) throw new HttpError(403, "Download authorization creator binding is invalid.");
        auditContext.creatorId = grant.creatorId;
        await authorizeCreatorLibraryFromRepository({ actor, asset, operation: "download", now: FIXED_NOW });
        grant.lastRequestAt = new Date().toISOString();
        grant.requestCount = (grant.requestCount || 0) + 1;
        await sendMedia(request, response, asset, { storage, attachment: true });
        recordAccessAudit(auditContext, request, "allow", request.headers.range ? 206 : 200, "download_access_granted");
        return;
      }
      const playbackMediaMatch = /^\/media\/library\/([^/]+)\/sessions\/([^/]+)$/.exec(url.pathname);
      if (playbackMediaMatch) {
        const assetId = decodeURIComponent(playbackMediaMatch[1]);
        const sessionId = decodeURIComponent(playbackMediaMatch[2]);
        auditContext.assetId = assetId;
        const asset = assetById.get(assetId);
        if (!asset || asset.product !== "creator_library") throw new HttpError(404, "Media not found.");
        const session = await getCookiePlaybackSession(request, sessionId, assetId);
        const actor = session.actorId;
        if (session.assetId !== assetId || session.purpose !== "playback") {
          throw new HttpError(403, "Playback session is not bound to this video.");
        }
        refreshAssetLifecycle(asset);
        ensureAssetNotPublished(asset);
        if (asset.ownerId !== session.creatorId) throw new HttpError(403, "Playback session creator binding is invalid.");
        auditContext.creatorId = session.creatorId;
        // The repository atomically checked current creator membership and advanced idle expiry.
        await sendMedia(request, response, asset, { storage });
        recordAccessAudit(auditContext, request, "allow", request.headers.range ? 206 : 200, "playback_access_granted");
        return;
      }
    }

    return sendJson(response, 404, { error: "Route not found." });
  } catch (error) {
    if (auditContext) {
      const status = error instanceof HttpError ? error.status : 500;
      recordAccessAudit(auditContext, request, "deny", status, error instanceof HttpError ? accessReasonCode(error) : "internal_error");
    }
    if (error instanceof HttpError) {
      if (error.status === 416) {
        const pathname = new URL(request.url, "http://" + HOST + ":" + PORT).pathname;
        const mediaPath = /^\/media\/(?:view-once\/([^/]+)|library\/([^/]+)(?:\/(?:sessions|downloads)\/[^/]+)?)$/.exec(pathname);
        const assetId = mediaPath ? (mediaPath[1] || mediaPath[2]) : null;
        const asset = assetId ? assetById.get(assetId) : null;
        const metadata = asset && !error.contentSize ? await storage.getObjectMetadata(asset.objectKey) : null;
        const contentSize = error.contentSize || metadata?.size;
        if (contentSize) {
          response.writeHead(416, {
            "Content-Range": "bytes */" + contentSize,
            "Cache-Control": "private, no-store, max-age=0",
            "Accept-Ranges": "bytes",
          });
          return response.end();
        }
      }
      return sendJson(response, error.status, { error: error.message });
    }
    return sendJson(response, 500, { error: "Local mock error." });
  }
}

const server = http.createServer((request, response) => {
  void handle(request, response);
});
server.on("close", () => { if (databasePool) void databasePool.end(); });
server.listen(PORT, HOST, () => {
  process.stdout.write("Hot-noodles private-media local mock: http://" + HOST + ":" + PORT + "\n");
});
