import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const STORAGE_BUCKETS = ["private-media", "profile-avatars", "profile-banners"] as const;
const LIST_PAGE_SIZE = 100;
const REMOVE_BATCH_SIZE = 100;
const MAX_OBJECTS_PER_REQUEST = 1000;
const RECENT_AUTH_SECONDS = 10 * 60;

function response(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function getSecretKey(): string | null {
  const secretMap = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretMap) {
    try {
      const parsed = JSON.parse(secretMap);
      if (parsed.default) return parsed.default;
    } catch {
      // Fall through to the legacy server-only key.
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? null;
}

function decodeJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

function isRecentAuthentication(claims: Record<string, unknown> | null): boolean {
  const authTime = Number(claims?.auth_time);
  if (!Number.isFinite(authTime)) return false;
  const age = Math.floor(Date.now() / 1000) - authTime;
  return age >= -60 && age <= RECENT_AUTH_SECONDS;
}

function isMissingAuthUser(error: unknown): boolean {
  const candidate = error as { status?: number; message?: string } | null;
  return Boolean(candidate && (
    candidate.status === 404 ||
    /user not found|user does not exist/i.test(candidate.message ?? "")
  ));
}

function validSegment(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\");
}

/**
 * Remove only objects under the authenticated user's own bucket prefix.
 * Listing starts at offset zero after each deletion so offset pagination cannot
 * skip objects as the result set shrinks. Work is bounded per invocation;
 * callers can safely retry while objects remain.
 */
async function removeOwnedObjects(
  admin: ReturnType<typeof createClient>,
  bucketName: string,
  userId: string,
  budget: { removed: number },
  renewLease: () => Promise<void>,
): Promise<"complete" | "budget_reached"> {
  async function cleanFolder(path: string): Promise<"complete" | "budget_reached"> {
    if (path !== userId && !path.startsWith(userId + "/")) {
      throw new Error("Storage path escaped the authenticated user's prefix");
    }

    while (true) {
      const { data, error } = await admin.storage.from(bucketName).list(path, {
        limit: LIST_PAGE_SIZE,
        offset: 0,
        sortBy: { column: "name", order: "asc" },
      });
      if (error) throw new Error("Could not list account Storage objects: " + error.message);
      const entries = data ?? [];
      if (entries.length === 0) return "complete";

      const files = entries.filter((entry) => entry.id !== null);
      const folders = entries.filter((entry) => entry.id === null);

      if (files.length > 0) {
        for (let start = 0; start < files.length; start += REMOVE_BATCH_SIZE) {
          const batch = files.slice(start, start + REMOVE_BATCH_SIZE);
          const remaining = MAX_OBJECTS_PER_REQUEST - budget.removed;
          if (remaining <= 0) return "budget_reached";

          const selected = batch.slice(0, remaining);
          const objectPaths = selected.map((entry) => {
            if (!validSegment(entry.name)) throw new Error("Invalid Storage object name");
            return path + "/" + entry.name;
          });

          await renewLease();
          const { error: removeError } = await admin.storage.from(bucketName).remove(objectPaths);
          if (removeError) throw new Error("Could not remove account Storage objects: " + removeError.message);
          budget.removed += objectPaths.length;

          if (selected.length < batch.length || budget.removed >= MAX_OBJECTS_PER_REQUEST) {
            return "budget_reached";
          }
        }
        // Re-list at offset zero because deleted files shift later entries forward.
        continue;
      }

      if (folders.length > 0) {
        for (const folder of folders) {
          if (!validSegment(folder.name)) throw new Error("Invalid Storage folder name");
          const result = await cleanFolder(path + "/" + folder.name);
          if (result === "budget_reached") return result;
        }
        // Empty virtual folders disappear after their contents are removed.
        continue;
      }

      return "complete";
    }
  }

  return await cleanFolder(userId);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return response({ error: "Method not allowed" }, 405);

  const authorization = req.headers.get("Authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return response({ error: "Authentication required" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const secretKey = getSecretKey();
  if (!supabaseUrl || !secretKey) {
    return response({ error: "Server configuration unavailable" }, 500);
  }

  const admin = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // The platform's default verify_jwt check validates the JWT signature before
  // this handler runs. Decode only the signed subject here so a retry can
  // reconcile the narrow case where Auth deletion succeeded but its response was lost.
  const claims = decodeJwtClaims(token);
  const claimedUserId = typeof claims?.sub === "string" ? claims.sub : "";
  if (!claimedUserId) return response({ error: "Invalid session token." }, 401);

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) {
    const { data: lookup, error: lookupError } = await admin.auth.admin.getUserById(claimedUserId);
    if (isMissingAuthUser(lookupError)) return response({ deleted: true });
    if (lookupError) return response({ error: "Could not confirm account status. Retry shortly." }, 503);
    if (lookup?.user) return response({ error: "Invalid or expired session. Sign in again before retrying." }, 401);
    return response({ error: "Could not confirm account status. Retry shortly." }, 503);
  }

  const userId = authData.user.id;
  if (claims?.sub !== userId || !isRecentAuthentication(claims)) {
    return response({ error: "For security, sign in again before deleting your account." }, 403);
  }

  let body: { confirmation?: string };
  try {
    body = await req.json();
  } catch {
    return response({ error: "Expected JSON body" }, 400);
  }
  if (body.confirmation !== "DELETE") {
    return response({ error: 'Type "DELETE" to confirm permanent account deletion.' }, 400);
  }

  // Install the durable lock through the database serialization function.
  // It takes the same profiles row lock as upload reservation/confirmation,
  // then returns a drain deadline covering both legacy tokens and all confirmed
  // reservations. Direct table inserts here would reintroduce the race.
  const { data: deletionRows, error: deletionStartError } = await admin.rpc(
    "begin_account_deletion",
    { p_user_id: userId },
  );
  const deletionState = Array.isArray(deletionRows) ? deletionRows[0] : null;
  if (deletionStartError) {
    if (deletionStartError.code === "0A000") {
      return response({
        error: "Account deletion is not available while an external media-storage connection or provider-managed media exists. Disconnect or migrate that storage first, then retry.",
        retryable: false,
      }, 409);
    }
    return response({ error: "Could not safely lock this account for deletion. Retry shortly." }, 503);
  }
  if (!deletionState?.requested_at || !deletionState?.drain_until) {
    return response({ error: "Could not safely lock this account for deletion. Retry shortly." }, 503);
  }

  const drainUntilMs = new Date(deletionState.drain_until).getTime();
  const remainingDrainSeconds = Math.ceil((drainUntilMs - Date.now()) / 1000);
  if (!Number.isFinite(drainUntilMs)) {
    return response({ error: "Could not confirm the upload safety deadline. Retry shortly." }, 503);
  }
  if (remainingDrainSeconds > 0) {
    return response({
      pending: true,
      retryable: true,
      retry_after_seconds: Math.max(60, remainingDrainSeconds),
      error: "Account access is locked. Existing and recently issued upload sessions must expire before permanent cleanup can safely finish.",
    }, 202);
  }

  // Only one request/device may perform destructive cleanup at a time.
  // The database lease expires after 15 minutes if this invocation crashes.
  const attemptToken = deletionState.attempt_token;
  if (typeof attemptToken !== "string" || !attemptToken) {
    const attemptExpiryMs = new Date(deletionState.attempt_expires_at).getTime();
    if (!Number.isFinite(attemptExpiryMs)) {
      return response({ error: "Another deletion request may be processing. Retry shortly.", retryable: true }, 503);
    }
    return response({
      pending: true,
      retryable: true,
      retry_after_seconds: Math.max(60, Math.ceil((attemptExpiryMs - Date.now()) / 1000)),
      error: "Another account-deletion request is already processing. Wait for it to finish or expire before retrying.",
    }, 202);
  }

  const renewLease = async (): Promise<void> => {
    const { error } = await admin.rpc("renew_account_deletion_attempt", {
      p_user_id: userId,
      p_attempt_token: attemptToken,
    });
    if (error) throw new Error("Account-deletion processing lease was lost. Retry after the current lease expires.");
  };

  const releaseDeletionLock = async (): Promise<boolean> => {
    const { error: releaseError } = await admin
      .from("account_deletion_locks")
      .delete()
      .eq("user_id", userId)
      .eq("attempt_token", attemptToken);
    if (releaseError) return false;

    // Confirm the lock is actually absent before telling the user deletion
    // was safely cancelled and normal account writes may resume.
    const { data: remainingLock, error: verifyError } = await admin
      .from("account_deletion_locks")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();
    return !verifyError && !remainingLock;
  };

  // Refuse to silently orphan or delete data from providers this function cannot clean.
  // Page the metadata query because PostgREST may cap a single response.
  const mediaRows: Array<{
    id: string;
    storage_provider: string;
    bucket_name: string;
    object_key: string;
  }> = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin
      .from("media_objects")
      .select("id, storage_provider, bucket_name, object_key")
      .eq("owner_id", userId)
      .order("id", { ascending: true })
      .range(offset, offset + 499);
    if (error) return response({ error: "Could not inspect account media before deletion." }, 503);
    mediaRows.push(...(data ?? []));
    if ((data?.length ?? 0) < 500) break;
  }

  const unsupportedMedia = mediaRows.filter((media) =>
    media.storage_provider !== "supabase" ||
    media.bucket_name !== "private-media" ||
    typeof media.object_key !== "string" ||
    !media.object_key.startsWith(userId + "/") ||
    media.object_key.includes("..")
  );
  if (unsupportedMedia.length > 0) {
    const lockReleased = await releaseDeletionLock();
    if (!lockReleased) {
      return response({
        error: "Deletion was blocked by unsupported media, but the account lock could not be safely released. Contact support before retrying.",
        retryable: true,
      }, 503);
    }
    return response({
      error: "This account has media in a storage location that this deletion process cannot safely remove. Contact support.",
      retryable: false,
    }, 409);
  }

  // External storage connections have no provider-specific deletion adapter.
  // Refuse deletion while any exist, even if no media metadata currently points to them.
  const { data: externalConnections, error: connectionsError } = await admin
    .from("storage_connections")
    .select("id")
    .eq("owner_id", userId)
    .limit(1);
  if (connectionsError) {
    return response({ error: "Could not inspect external storage connections. No Storage objects were removed.", retryable: true }, 503);
  }
  if ((externalConnections?.length ?? 0) > 0) {
    const lockReleased = await releaseDeletionLock();
    if (!lockReleased) {
      return response({
        error: "Deletion was blocked by an external storage connection, but the account lock could not be safely released. Contact support before retrying.",
        retryable: true,
      }, 503);
    }
    return response({
      error: "This account has an external storage connection that cannot yet be safely removed. Disconnect it or contact support before deleting the account.",
      retryable: false,
    }, 409);
  }

  // Do not remove an owner's files if a different account's post still references
  // one of their media rows. This check happens before any Storage deletion.
  const mediaIds = mediaRows.map((media) => media.id);
  for (let start = 0; start < mediaIds.length; start += 100) {
    const batch = mediaIds.slice(start, start + 100);
    const { data: foreignReferences, error: referenceError } = await admin
      .from("posts")
      .select("id")
      .neq("owner_id", userId)
      .in("media_id", batch)
      .limit(1);
    if (referenceError) {
      return response({ error: "Could not verify whether account media is shared. No Storage objects were removed.", retryable: true }, 503);
    }
    if ((foreignReferences?.length ?? 0) > 0) {
      const lockReleased = await releaseDeletionLock();
      if (!lockReleased) {
        return response({
          error: "Deletion was blocked by a shared-media reference, but the account lock could not be safely released. Contact support before retrying.",
          retryable: true,
        }, 503);
      }
      return response({
        error: "Some account media is still referenced by another account's post. Contact support before deleting this account.",
        retryable: false,
      }, 409);
    }
  }

  const budget = { removed: 0 };
  try {
    for (const bucketName of STORAGE_BUCKETS) {
      const result = await removeOwnedObjects(admin, bucketName, userId, budget, renewLease);
      if (result === "budget_reached") {
        return response({
          error: "Account media cleanup is continuing. Submit the same confirmation again to continue.",
          retryable: true,
          objects_removed_this_request: budget.removed,
        }, 503);
      }
    }
  } catch (error) {
    return response({
      error: error instanceof Error ? error.message : "Storage cleanup failed.",
      retryable: true,
      objects_removed_this_request: budget.removed,
    }, 503);
  }

  // posts.media_id is ON DELETE RESTRICT, so remove owned posts before Auth deletion
  // cascades through profiles and media metadata. Delete in bounded batches.
  while (true) {
    const { data: posts, error: postsError } = await admin
      .from("posts")
      .select("id")
      .eq("owner_id", userId)
      .order("id", { ascending: true })
      .limit(200);
    if (postsError) {
      return response({ error: "Storage is clean, but account posts still need deletion. Retry this request.", retryable: true }, 503);
    }
    const postIds = (posts ?? []).map((post) => post.id);
    if (postIds.length === 0) break;

    await renewLease();
    const { error: deletePostsError } = await admin.from("posts").delete().in("id", postIds);
    if (deletePostsError) {
      return response({ error: "Storage is clean, but account posts still need deletion. Retry this request.", retryable: true }, 503);
    }
  }

  const { data: remainingPosts, error: remainingPostsError } = await admin
    .from("posts").select("id").eq("owner_id", userId).limit(1);
  if (remainingPostsError || (remainingPosts?.length ?? 0) > 0) {
    return response({ error: "Could not confirm that all account posts were removed. Retry this request.", retryable: true }, 503);
  }

  // Final reconciliation sweep after post deletion and immediately before
  // Auth deletion. This catches any late object that completed while the first
  // Storage pass and relational cleanup were running.
  try {
    for (const bucketName of STORAGE_BUCKETS) {
      const result = await removeOwnedObjects(admin, bucketName, userId, budget, renewLease);
      if (result === "budget_reached") {
        return response({
          error: "Final Storage reconciliation is continuing. Submit the same confirmation again to continue.",
          retryable: true,
          objects_removed_this_request: budget.removed,
        }, 503);
      }
    }
  } catch (error) {
    return response({
      error: error instanceof Error ? error.message : "Final Storage reconciliation failed.",
      retryable: true,
      objects_removed_this_request: budget.removed,
    }, 503);
  }

  await renewLease();
  const { error: deleteUserError } = await admin.auth.admin.deleteUser(userId);
  if (deleteUserError) {
    // Reconcile an ambiguous Auth response before telling the client to retry.
    // Only an explicit "user missing" response proves deletion succeeded.
    // A null/empty lookup without that definitive error is inconclusive.
    const { data: lookup, error: lookupError } = await admin.auth.admin.getUserById(userId);
    if (lookupError) {
      if (!isMissingAuthUser(lookupError)) {
        return response({ error: "Account data cleanup completed, but Auth deletion could not be confirmed. Retry or contact support.", retryable: true }, 503);
      }
    } else if (lookup?.user) {
      return response({ error: "Account data cleanup completed, but Auth deletion could not be confirmed. Retry or contact support.", retryable: true }, 503);
    } else {
      return response({ error: "Account data cleanup completed, but Auth deletion status is inconclusive. Retry or contact support.", retryable: true }, 503);
    }
  }

  return response({ deleted: true });
});
