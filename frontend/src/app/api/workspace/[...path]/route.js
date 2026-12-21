import { santaReleased } from "@/lib/santa-release";
import { accessSession, authConfig } from "@/lib/cognito-server";

const allowed = /^(?:events|events\/create|events\/extract(?:\/(?:capabilities|[a-f0-9-]+))?|events\/[a-f0-9-]+(?:\/plan)?|dashboard|calendar|festivals(?:\/[a-z0-9-]+\/plan)?|gifts(?:\/(?:targets|[a-f0-9-]+))?|navigation\/(?:geocode|route|arrival)|reminders(?:\/(?:[a-z0-9-]+|festival-(?:gift|departure|pre-day|event-day)-FESTIVAL%23[0-9]{4}%23[a-z0-9-]+))?|notifications(?:\/[a-z0-9-]+)?|me(?:\/preferences)?|assistant\/(?:turns|sessions(?:\/(?:current|[a-f0-9-]+))?|drafts\/[a-f0-9-]+\/confirm)|uploads\/presign|santa(?:\/(?:[0-9a-f-]{36}|codes\/[A-Za-z0-9]{6}(?:\/join)?))?)$/;
const headers = { "Cache-Control": "private, no-store", "Content-Type": "application/json" };

function failure(status, code, message) {
  return Response.json({ error: { code, message } }, { status, headers });
}

async function forward(request, { params }) {
  const { path } = await params;
  const resource = path.map(encodeURIComponent).join("/");
  if (!allowed.test(resource) || (!santaReleased && path[0] === "santa")) return failure(404, "NOT_FOUND", "Unknown workspace route.");
  try {
    const isRead = request.method === "GET";
    if (!isRead && request.headers.get("origin") !== authConfig().origin.origin) {
      return failure(403, "INVALID_ORIGIN", "Request origin is not allowed.");
    }
    const session = await accessSession();
    if (!session.token || session.expiresAt <= Date.now()) {
      return failure(401, "AUTH_REQUIRED", "Sign in to use the workspace.");
    }
    const base = new URL(process.env.WORKSPACE_API_BASE_URL || process.env.NEXT_PUBLIC_API_BASE_URL);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
    if (base.username || base.password || (base.protocol !== "https:" && !(local && process.env.NODE_ENV === "development"))) {
      return failure(503, "API_UNAVAILABLE", "The workspace endpoint is not configured.");
    }
    base.pathname = base.pathname.replace(/\/+$/, "") + "/" + resource;
    base.search = request.nextUrl.search;
    const forwarded = { Accept: "application/json", Authorization: "Bearer " + session.token };
    const ifMatch = request.headers.get("if-match");
    if (ifMatch) forwarded["If-Match"] = ifMatch;
    let body;
    if (!isRead && request.body) {
      forwarded["Content-Type"] = "application/json";
      body = request.body;
    }
    const response = await fetch(base, {
      method: request.method, headers: forwarded, body, ...(body && { duplex: "half" }),
      cache: "no-store", redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(29_000)]),
    });
    const requestId = response.headers.get("x-request-id") ?? response.headers.get("x-amzn-requestid");
    const retryAfter = response.headers.get("retry-after");
    const responseHeaders = { ...headers, ...(requestId && { "x-request-id": requestId }), ...(retryAfter && { "retry-after": retryAfter }) };
    if (resource === "assistant/turns" && response.status === 429) {
      const payload = await response.clone().json().catch(() => null);
      if (!payload?.error?.code) {
        return Response.json({ error: { code: "WORKSPACE_THROTTLED", message: "The workspace API is busy. Try again shortly.", requestId } },
          { status: 429, headers: responseHeaders });
      }
    }
    return new Response(response.body, { status: response.status, headers: responseHeaders });
  } catch {
    return failure(503, "API_UNAVAILABLE", "The workspace service did not respond.");
  }
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
