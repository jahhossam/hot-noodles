import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: corsHeaders });
  }

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Authentication required" }), { status: 401, headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) {
    return new Response(JSON.stringify({ error: "Server configuration unavailable" }), { status: 500, headers: corsHeaders });
  }

  const supabase = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return new Response(JSON.stringify({ error: "Invalid or expired session" }), { status: 401, headers: corsHeaders });
  }

  let body: { media_id?: string };
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "Expected JSON body" }), { status: 400, headers: corsHeaders });
  }

  const mediaId = body.media_id;
  if (!mediaId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaId)) {
    return new Response(JSON.stringify({ error: "A valid media_id is required" }), { status: 400, headers: corsHeaders });
  }

  const { data: media, error: mediaError } = await supabase.from("media_objects")
    .select("bucket_name, object_key, status").eq("id", mediaId).maybeSingle();
  if (mediaError || !media || media.status !== "ready") {
    return new Response(JSON.stringify({ error: "Media not found or access denied" }), { status: 404, headers: corsHeaders });
  }

  const storage = supabase.storage.from(media.bucket_name);
  const expiresIn = 120;
  const { data: full, error: fullError } = await storage.createSignedUrl(media.object_key, expiresIn);
  if (fullError || !full?.signedUrl) {
    return new Response(JSON.stringify({ error: "Unable to create media link" }), { status: 403, headers: corsHeaders });
  }

  // Storage generates this small WebP preview on demand; no duplicate object is stored.
  // Projects without Image Transformations enabled transparently fall back to the original.
  let thumbnailUrl: string | null = null;
  const { data: thumbnail, error: thumbnailError } = await storage.createSignedUrl(
    media.object_key,
    expiresIn,
    { transform: { width: 480, height: 480, resize: "contain", quality: 45 } },
  );
  if (!thumbnailError && thumbnail?.signedUrl) thumbnailUrl = thumbnail.signedUrl;

  return new Response(JSON.stringify({
    signed_url: full.signedUrl,
    thumbnail_url: thumbnailUrl,
    expires_in: expiresIn,
  }), { status: 200, headers: corsHeaders });
});
