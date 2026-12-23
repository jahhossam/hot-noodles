import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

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

function response(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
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

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) {
    return response({ error: "Invalid or expired session" }, 401);
  }

  let body: { media_id?: string };
  try {
    body = await req.json();
  } catch {
    return response({ error: "Expected JSON body" }, 400);
  }

  const mediaId = body.media_id ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaId)) {
    return response({ error: "A valid media ID is required" }, 400);
  }

  // The RPC locks the media row, checks for post references after acquiring the
  // lock, and marks it deleting. A posts trigger takes a conflicting lock and
  // rejects any new attachment while deletion is in progress.
  const { data: claimRows, error: claimError } = await admin.rpc("claim_media_for_deletion", {
    p_media_id: mediaId,
    p_owner_id: authData.user.id,
  });

  if (claimError) {
    return response({ error: "Could not safely claim media for deletion" }, 500);
  }

  const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
  if (!claim?.claimed) {
    if (claim?.reason === "still_referenced") {
      return response({ deleted: false, reason: "still_referenced" });
    }
    if (claim?.reason === "not_found") {
      // The requested cleanup is already complete from the caller's perspective.
      // Return a terminal result so the browser retry queue can discard the item.
      return response({ deleted: false, reason: "not_found" });
    }
    if (claim?.reason === "unsupported_provider") {
      return response({ deleted: false, reason: "unsupported_provider" });
    }
    if (claim?.reason === "cleanup_in_progress") {
      return response({
        deleted: false,
        reason: "cleanup_in_progress",
        retry_after_seconds: 600,
      });
    }
    return response({ error: "Media is not in a deletable state", reason: claim?.reason ?? "unknown" }, 409);
  }

  // This privileged client must never delete outside the authenticated owner's
  // private-media namespace, even if a malformed or legacy registry row exists.
  const expectedObjectPrefix = `${authData.user.id}/`;
  if (
    claim.bucket_name !== "private-media" ||
    typeof claim.object_key !== "string" ||
    !claim.object_key.startsWith(expectedObjectPrefix) ||
    claim.object_key.includes("..") ||
    typeof claim.lease_token !== "string"
  ) {
    return response({ error: "Media storage location failed ownership validation" }, 409);
  }

  // Keep the row in the deleting state if Storage removal fails. That blocks
  // new post references and allows this same request to be retried safely.
  const { error: storageError } = await admin.storage
    .from(claim.bucket_name)
    .remove([claim.object_key]);

  if (storageError) {
    return response({
      error: "Storage deletion did not complete; retry after the cleanup lease expires",
      retryable: true,
      retry_after_seconds: 600,
    }, 503);
  }

  // ON DELETE RESTRICT remains the final database guard. The trigger prevents
  // new references after the claim, and this delete removes the metadata only
  // after Storage has confirmed removal.
  const { data: removedRecord, error: recordError } = await admin.from("media_objects")
    .delete()
    .eq("id", mediaId)
    .eq("owner_id", authData.user.id)
    .eq("status", "deleting")
    .eq("cleanup_lease_token", claim.lease_token)
    .select("id")
    .maybeSingle();

  if (recordError) {
    return response({
      error: "Storage was removed but the media record still needs cleanup",
      retryable: true,
      retry_after_seconds: 600,
    }, 503);
  }

  if (!removedRecord) {
    return response({
      deleted: false,
      reason: "lease_superseded",
      retryable: true,
      retry_after_seconds: 600,
    }, 409);
  }

  return response({ deleted: true });
});
