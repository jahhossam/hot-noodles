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

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("account_deletion_requested_at")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (profileError || !profile || profile.account_deletion_requested_at) {
    return response({ error: "This account cannot start an upload while account deletion is pending." }, 403);
  }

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

  const bucket = "private-media";
  const objectKey = authData.user.id + "/" + crypto.randomUUID() + "." + extension;
  const { data, error } = await admin.storage.from(bucket).createSignedUploadUrl(objectKey);
  if (error || !data?.token) {
    return response({ error: "Could not prepare a secure upload" }, 503);
  }

  return response({ bucket, object_key: objectKey, token: data.token }, 201);
});
