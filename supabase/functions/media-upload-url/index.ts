import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const allowedTypes: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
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
  if (!supabaseUrl || !secretKey) return response({ error: "Server configuration unavailable" }, 500);

  const admin = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) return response({ error: "Invalid or expired session" }, 401);

  let body: { mime_type?: string; size_bytes?: number };
  try {
    body = await req.json();
  } catch {
    return response({ error: "Expected JSON body" }, 400);
  }

  const mimeType = body.mime_type ?? "";
  const sizeBytes = Number(body.size_bytes);
  const extension = allowedTypes[mimeType];
  if (!extension) return response({ error: "Unsupported image type" }, 415);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 50 * 1024 * 1024) {
    return response({ error: "Image must be between 1 byte and 50 MB" }, 413);
  }

  // Reserve only after request validation. The short lease is not enough
  // to expose a token; it must be confirmed after Storage creates the token.
  const { data: reservationRows, error: reservationError } = await admin.rpc(
    "reserve_account_media_upload",
    { p_user_id: authData.user.id },
  );
  const reservation = Array.isArray(reservationRows) ? reservationRows[0] : null;
  if (reservationError) {
    const locked = reservationError.code === "55000";
    return response(
      { error: locked ? "This account cannot start an upload while account deletion is pending." : "Could not reserve a secure upload. Please retry." },
      locked ? 403 : 503,
    );
  }
  if (!reservation?.reservation_id) {
    return response({ error: "Could not reserve a secure upload. Please retry." }, 503);
  }

  const bucket = "private-media";
  const objectKey = authData.user.id + "/" + crypto.randomUUID() + "." + extension;
  const { data, error } = await admin.storage.from(bucket).createSignedUploadUrl(objectKey);
  if (error || !data?.token) {
    // The short reservation expires automatically if token creation fails.
    return response({ error: "Could not prepare a secure upload" }, 503);
  }

  // Confirm only after token creation. This transaction serializes against
  // deletion-lock creation and extends the drain deadline to 26 hours after
  // token issuance. If deletion won the race, do not return the token.
  const { data: confirmationRows, error: confirmationError } = await admin.rpc(
    "confirm_account_media_upload",
    {
      p_user_id: authData.user.id,
      p_reservation_id: reservation.reservation_id,
    },
  );
  const confirmation = Array.isArray(confirmationRows) ? confirmationRows[0] : null;
  if (confirmationError) {
    const deletionStarted = confirmationError.code === "55000";
    return response(
      { error: deletionStarted ? "Account deletion began while the upload was being prepared. The upload token was not issued." : "Could not confirm the upload reservation. The upload token was not issued; please retry." },
      deletionStarted ? 409 : 503,
    );
  }
  if (!confirmation?.expires_at) {
    return response({ error: "Could not confirm the upload reservation. The upload token was not issued; please retry." }, 503);
  }

  return response({ bucket, object_key: objectKey, token: data.token }, 201);
});
