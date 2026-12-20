function escapeAttribute(value) {
  return value.replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
}

function readUnsubscribeFields(params, confirmed) {
  const email = params.getAll("email");
  const token = params.getAll("token");
  const confirmation = params.getAll("confirm");
  if (email.length !== 1 || token.length !== 1 || !email[0].trim() || !token[0]) return null;
  if (confirmed && (confirmation.length !== 1 || confirmation[0] !== "yes")) return null;
  return {email: email[0].trim().toLowerCase(), token: token[0]};
}

function confirmationHtml(email, token) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Confirm unsubscribe | Hyperfya</title><main><h1>Confirm unsubscribe</h1><p>Choose the button below to stop receiving Hyperfya emails.</p><form method="post" action="/api/unsubscribe"><input type="hidden" name="email" value="${escapeAttribute(email)}"><input type="hidden" name="token" value="${escapeAttribute(token)}"><button type="submit" name="confirm" value="yes">Unsubscribe</button></form></main></html>`;
}

export async function handleUnsubscribe(request, url, response, deps) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  const post = request.method === "POST";
  let params = url.searchParams;
  if (post) {
    if (String(request.headers["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
      return deps.json(response, 415, {error: "Submit the unsubscribe confirmation form."});
    }
    params = new URLSearchParams(await deps.readRawBody(request));
  }
  const fields = readUnsubscribeFields(params, post);
  if (!fields) return deps.json(response, 400, {error: "Invalid unsubscribe confirmation."});
  const {email, token} = fields;
  if (!deps.isEmail(email) || !deps.isValidAccessToken(email, token)) return deps.json(response, 401, {error: "Invalid unsubscribe link."});
  if (!post) {
    response.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
    return response.end(confirmationHtml(email, token));
  }
  return deps.withStoreMutation(async () => {
    const store = await deps.loadStore();
    const lead = store.leads.find(item => item.email === email);
    if (lead && !lead.unsubscribedAt) {
      lead.unsubscribedAt = new Date().toISOString();
      await deps.saveStore(store);
    }
    return deps.json(response, 200, {ok:true, message:"You have been unsubscribed."});
  });
}
