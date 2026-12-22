// Independent hosting only. Never trust client-supplied identity headers.
const decode = s => {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw Error('encoding');
  return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
};
const json = s => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(s)));
export async function verifyAccess(request, env, fetchKeys=fetch, now=Math.floor(Date.now()/1000)) {
  try {
    const issuer=env.CF_ACCESS_ISSUER, audience=env.CF_ACCESS_AUD, owner=env.CF_ACCESS_OWNER_SUB;
    if(typeof issuer!=='string'||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||
       typeof audience!=='string'||!audience||typeof owner!=='string'||!owner) return null;
    const token=request.headers.get('Cf-Access-Jwt-Assertion');
    if(!token||token.length>16384) return null;
    const parts=token.split('.');
    if(parts.length!==3) return null;
    const [h,p,s]=parts, header=json(h), claims=json(p);
    if(header.alg!=='RS256'||typeof header.kid!=='string'||!header.kid||header.crit!==undefined) return null;
    if(claims.iss!==issuer||!Array.isArray(claims.aud)||!claims.aud.includes(audience)||
       claims.sub!==owner||!Number.isSafeInteger(claims.exp)||claims.exp<=now||
       !Number.isSafeInteger(claims.iat)||claims.iat>now+30||
       (claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>now))) return null;
    const response=await fetchKeys(issuer+'/cdn-cgi/access/certs',{redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!response.ok) return null;
    const jwks=await response.json();
    if(!Array.isArray(jwks.keys)) return null;
    const matches=jwks.keys.filter(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
    if(matches.length!==1) return null;
    const key=await crypto.subtle.importKey('jwk',matches[0],{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    const valid=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(s),new TextEncoder().encode(h+'.'+p));
    return valid ? 'cf-access:'+claims.sub : null;
  } catch { return null; }
}
export function authenticatedHandler(handler) {
  return {async fetch(request,env) {
    const identity=await verifyAccess(request,env);
    if(!identity) return new Response('Access denied',{status:403,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
    const headers=new Headers(request.headers);
    headers.delete('oai-authenticated-user-id');
    headers.delete('Cf-Access-Jwt-Assertion');
    headers.delete('Cf-Access-Authenticated-User-Email');
    headers.set('oai-authenticated-user-id',identity);
    return handler.fetch(new Request(request,{headers}),env);
  }};
}
