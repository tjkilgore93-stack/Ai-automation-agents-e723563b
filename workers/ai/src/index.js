// Only process liveness is available until private identity and model bindings are verified.
export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== "/health" || request.method !== "GET") {
      return new Response(null, { status: 404 });
    }
    return Response.json({ service: "hyperfya-ai", alive: true, ready: false },
      { status: 503, headers: { "cache-control": "no-store" } });
  }
};
