// Prevent Pages' HTML fallback from being mistaken for a successful API check.
import { onRequest as api } from "./api/[[path]].js";

export function onRequest({ request, env }) {
  if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }
  const url = new URL(request.url);
  url.pathname = "/api/health";
  return api({ request: new Request(url, request), env });
}
