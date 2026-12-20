// Local adapter only. Pages remains the owner of the existing API implementation.
import { onRequest } from "../../../functions/api/[[path]].js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      url.pathname = "/api/health";
      return onRequest({ request: new Request(url, request), env });
    }
    if (!url.pathname.startsWith("/api/")) return new Response(null, { status: 404 });
    return onRequest({ request, env });
  }
};
