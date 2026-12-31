const PAGES_ORIGIN = "https://jahhossam.github.io";
const PAGES_PREFIX = "/hot-noodles";

function configuredOrigin(value, label) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error(label + " must be an absolute URL."); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password ||
      parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error(label + " must be an HTTPS origin without credentials or a path.");
  }
  return parsed.origin;
}

function pagesUrl(pathname, search) {
  const path = pathname.startsWith(PAGES_PREFIX + "/") || pathname === PAGES_PREFIX
    ? pathname
    : pathname === "/" ? PAGES_PREFIX + "/" : PAGES_PREFIX + pathname;
  return PAGES_ORIGIN + path + search;
}

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    if (incoming.protocol !== "https:") return new Response("HTTPS required.", { status: 400 });

    if (incoming.pathname.startsWith("/api/") || incoming.pathname === "/api" ||
        incoming.pathname.startsWith("/media/") || incoming.pathname === "/media") {
      let gatewayOrigin;
      try { gatewayOrigin = configuredOrigin(env.GATEWAY_ORIGIN, "GATEWAY_ORIGIN"); }
      catch { return new Response("Gateway is not configured.", { status: 503 }); }

      const target = new URL(incoming.pathname + incoming.search, gatewayOrigin);
      const upstreamRequest = new Request(target, request);
      upstreamRequest.headers.set("X-Forwarded-Host", incoming.host);
      upstreamRequest.headers.set("X-Forwarded-Proto", "https");
      try {
        const upstream = await fetch(upstreamRequest, { redirect: "manual" });
        // Preserve Set-Cookie, Range and streaming response headers/body. In
        // particular, the browser must receive the host-only HttpOnly cookie.
        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: upstream.headers,
        });
      } catch {
        return new Response("Creator Library gateway is temporarily unavailable.", {
          status: 502,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }

    const target = pagesUrl(incoming.pathname, incoming.search);
    try {
      const upstream = await fetch(new Request(target, request), { redirect: "manual" });
      const headers = new Headers(upstream.headers);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    } catch {
      return new Response("Hot-noodles is temporarily unavailable.", {
        status: 502,
        headers: { "Cache-Control": "no-store" },
      });
    }
  },
};
