import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const allowedTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);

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

async function deterministicMediaId(ownerId: string, bucketName: string, objectKey: string): Promise<string> {
  const input = new TextEncoder().encode(ownerId + ":" + bucketName + ":" + objectKey);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

async function readFileHeader(url: string): Promise<Uint8Array | null> {
  const response = await fetch(url, { headers: { Range: "bytes=0-31" } });
  if (!response.ok) return null;

  const reader = response.body?.getReader();
  if (!reader) return null;

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < 32) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) {
        chunks.push(value);
        total += value.length;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The stream may already be closed.
    }
  }

  if (total < 12) return null;
  const header = new Uint8Array(Math.min(total, 32));
  let offset = 0;
  for (const chunk of chunks) {
    const length = Math.min(chunk.length, header.length - offset);
    if (length <= 0) break;
    header.set(chunk.subarray(0, length), offset);
    offset += length;
  }
  return header;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    ascii(bytes, 1, 7) === "PNG\r\n\x1a\n"
  ) {
    return "image/png";
  }

  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6))) {
    return "image/gif";
  }

  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return "image/webp";
  }

  if (bytes.length >= 16 && ascii(bytes, 4, 4) === "ftyp") {
    const brands = [8, 16, 20, 24, 28]
      .filter((offset) => offset + 4 <= bytes.length)
      .map((offset) => ascii(bytes, offset, 4));
    if (brands.includes("avif") || brands.includes("avis")) {
      return "image/avif";
    }
  }

  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: corsHeaders });
  }

  const authorization = req.headers.get("Authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) {
    return new Response(JSON.stringify({ error: "Authentication required" }), { status: 401, headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const secretKey = getSecretKey();
  if (!supabaseUrl || !secretKey) {
    return new Response(JSON.stringify({ error: "Server configuration unavailable" }), { status: 500, headers: corsHeaders });
  }

  const admin = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) {
    return new Response(JSON.stringify({ error: "Invalid or expired session" }), { status: 401, headers: corsHeaders });
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("account_deletion_requested_at")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (profileError || !profile || profile.account_deletion_requested_at) {
    return new Response(JSON.stringify({ error: "This account cannot upload while account deletion is pending." }), { status: 403, headers: corsHeaders });
  }

  let body: { object_key?: string; mime_type?: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Expected JSON body" }), { status: 400, headers: corsHeaders });
  }

  const objectKey = body.object_key ?? "";
  const mimeType = body.mime_type ?? "";
  const userId = authData.user.id;

  if (!objectKey.startsWith(userId + "/") || objectKey.includes("..") || objectKey.startsWith("/")) {
    return new Response(JSON.stringify({ error: "Invalid media path" }), { status: 403, headers: corsHeaders });
  }
  if (!allowedTypes.has(mimeType)) {
    return new Response(JSON.stringify({ error: "Unsupported image type" }), { status: 415, headers: corsHeaders });
  }

  const bucketName = "private-media";
  const mediaId = await deterministicMediaId(userId, bucketName, objectKey);

  // Return the same media row for every retry of this uploaded object.
  const { data: existingMedia, error: existingError } = await admin
    .from("media_objects")
    .select("id, owner_id, bucket_name, object_key, mime_type, size_bytes, status, created_at")
    .eq("id", mediaId)
    .maybeSingle();

  if (existingError) {
    return new Response(JSON.stringify({ error: "Could not check uploaded media registration" }), { status: 500, headers: corsHeaders });
  }
  const { data: fileInfo, error: infoError } = await admin.storage
    .from(bucketName)
    .info(objectKey);

  if (infoError || !fileInfo) {
    return new Response(JSON.stringify({ error: "Uploaded file not found" }), { status: 404, headers: corsHeaders });
  }

  const metadata = fileInfo.metadata ?? {};
  const actualSize = Number(metadata.size ?? metadata.contentLength ?? fileInfo.size ?? 0);
  const storedMime = metadata.mimetype ?? metadata.contentType ?? null;

  if (!Number.isFinite(actualSize) || actualSize < 1 || actualSize > 50 * 1024 * 1024) {
    return new Response(JSON.stringify({ error: "Uploaded file is outside the allowed size" }), { status: 413, headers: corsHeaders });
  }
  if (storedMime && storedMime !== mimeType) {
    return new Response(JSON.stringify({ error: "Uploaded file type does not match the declared type" }), { status: 415, headers: corsHeaders });
  }

  const { data: signedData, error: signedError } = await admin.storage
    .from("private-media")
    .createSignedUrl(objectKey, 60);

  if (signedError || !signedData?.signedUrl) {
    return new Response(JSON.stringify({ error: "Could not verify uploaded file contents" }), { status: 422, headers: corsHeaders });
  }

  let header: Uint8Array | null;
  try {
    header = await readFileHeader(signedData.signedUrl);
  } catch {
    header = null;
  }

  if (!header) {
    return new Response(JSON.stringify({ error: "Could not inspect uploaded file contents" }), { status: 422, headers: corsHeaders });
  }

  const detectedMime = detectImageMime(header);
  if (!detectedMime || detectedMime !== mimeType) {
    return new Response(JSON.stringify({ error: "File contents do not match an allowed image type" }), { status: 415, headers: corsHeaders });
  }

  // A previously registered row is reusable only while its Storage object still
  // exists and its current contents continue to match the registered metadata.
  if (existingMedia) {
    if (
      existingMedia.owner_id !== userId ||
      existingMedia.bucket_name !== bucketName ||
      existingMedia.object_key !== objectKey ||
      existingMedia.status !== "ready" ||
      existingMedia.mime_type !== detectedMime ||
      Number(existingMedia.size_bytes) !== actualSize
    ) {
      return new Response(JSON.stringify({ error: "Media registration conflicts with this upload" }), { status: 409, headers: corsHeaders });
    }
    return new Response(JSON.stringify({ media: existingMedia }), { status: 200, headers: corsHeaders });
  }

  const { data: media, error: insertError } = await admin
    .from("media_objects")
    .insert({
      id: mediaId,
      owner_id: userId,
      storage_provider: "supabase",
      bucket_name: bucketName,
      object_key: objectKey,
      mime_type: detectedMime,
      size_bytes: actualSize,
      status: "ready",
    })
    .select("id, owner_id, bucket_name, object_key, mime_type, size_bytes, status, created_at")
    .single();

  if (insertError || !media) {
    // Two retries may reach finalization at the same time. The deterministic
    // primary key makes the losing insert safe; return the winner's row.
    const { data: registeredMedia, error: lookupError } = await admin
      .from("media_objects")
      .select("id, owner_id, bucket_name, object_key, mime_type, size_bytes, status, created_at")
      .eq("id", mediaId)
      .maybeSingle();

    if (!lookupError && registeredMedia &&
      registeredMedia.owner_id === userId &&
      registeredMedia.bucket_name === bucketName &&
      registeredMedia.object_key === objectKey &&
      registeredMedia.status === "ready") {
      return new Response(JSON.stringify({ media: registeredMedia }), { status: 200, headers: corsHeaders });
    }
    return new Response(JSON.stringify({ error: "Could not register uploaded media" }), { status: 409, headers: corsHeaders });
  }

  return new Response(JSON.stringify({ media }), { status: 201, headers: corsHeaders });
});